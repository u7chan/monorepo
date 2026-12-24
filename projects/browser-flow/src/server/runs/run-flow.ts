import type { Browser, ElementHandle, Page } from 'playwright'
import { describeTarget } from '../../shared/describe'
import type { Value, Values } from '../../shared/types'
import {
  BrowserError,
  explain,
  fillSecret,
  locate,
  openBrowser,
  openPage,
  visit,
  watchTraffic,
  type Traffic,
} from '../browser'
import type { Credentials } from '../credentials/credentials'
import {
  readablePath,
  type Flow,
  type ListField,
  type Step,
  type ValueField,
} from '../flows/definition'
import { coverSecrets } from '../pages/cover'
import { takeRows, type Taken } from '../pages/rows'
import { flowMask, type Secrets } from './secrets'
import { takeStepShot, type ShotPlace, type TakenShot } from './shots'

export type FlowOutcome =
  | { status: 'succeeded'; values: Values }
  | { status: 'failed'; error: string; screenshot: Uint8Array | null }

export type RunFlowOptions = {
  secrets: Secrets
  credentials?: Credentials
  onStep?: (index: number) => void
  onDetail?: (text: string) => void
  onShot?: (index: number, shot: TakenShot) => void
  stepTimeoutMs?: number
}

const maxDetailLength = 300
const maxLoggedRows = 3

type Session = {
  page: Page
  traffic: Traffic
  flow: Flow
  secrets: Secrets
  credentials: Credentials
  values: Values
  filled: ElementHandle[]
  mask: (text: string) => string
  detail: (text: string) => void
}

export function readNumber(text: string): number | null {
  const normalized = text.normalize('NFKC').replaceAll('\u2212', '-')
  const [match, another] = normalized.matchAll(/-?[¥$]?\d[\d,]*(?:\.\d+)?/g)
  if (!match || another) return null
  const hasUnclearSign = /[-▲△▼]\s*\p{Sc}?\s*$/u.test(normalized.slice(0, match.index))
  return hasUnclearSign ? null : Number(match[0].replace(/[¥$,]/g, ''))
}

async function extractValue(session: Session, name: string, { target, type }: ValueField) {
  const { page, detail } = session
  detail(`「${name}」を探す場所: ${describeTarget(target)}`)
  // 文字と HTML を別々に読まない: 間にページが書き換わると、ログが値の根拠にならない
  const taken = await locate(page, target).evaluate((element) => ({
    content: (element as HTMLElement).innerText ?? element.textContent ?? '',
    source: element.outerHTML,
    inner: element.textContent ?? '',
  }))
  return readValue(session, name, taken, type)
}

async function extractList(session: Session, name: string, field: ListField) {
  const { page, detail } = session
  detail(`「${name}」の行を探す場所: ${field.css}`)
  const rows = await takeRows(page, name, field)
  detail(`${rows.length} 行を取得します`)
  const values = rows.map((row, index) =>
    row.map((taken, at) => {
      const cell = field.cells[at]!
      if (!taken) return null
      const label = [name, `${index + 1} 行目`, ...(cell.name ? [cell.name] : [])].join(' / ')
      const read = (item: Taken) =>
        readValue(session, label, item, cell.type, index < maxLoggedRows)
      return Array.isArray(taken) ? taken.map(read) : read(taken)
    }),
  )
  if (rows.length > maxLoggedRows)
    detail(`${maxLoggedRows + 1} 行目からは、HTML をログに残しません`)
  if (field.cells[0]!.name === null) return values.map(([value]) => value ?? null)
  return values.map((row) =>
    Object.fromEntries(field.cells.map((cell, at) => [cell.name!, row[at] ?? null])),
  )
}

function readValue(
  { mask, detail }: Session,
  name: string,
  { content, source, inner }: Taken,
  type: ValueField['type'],
  isLogged = true,
): Value {
  const hasSecret = (value: string) => mask(value) !== value
  const text = content.trim()
  const value = readNumber(text)
  // 数値にしたあとだけで調べない: 先頭の 0 が消え、シークレットと一致しなくなる
  const isSecret = [content, inner, String(value)].some(hasSecret)
  // HTML の中の一致だけを伏せて済ませない: タグで分かれた値は一致せず、そのまま残る
  if (isLogged) detail(isSecret ? '***' : source)
  if (type === 'text') return text
  if (value === null) throw new BrowserError(`「${name}」を数値として読めません: ${text}`)
  if (isSecret)
    throw new BrowserError(`「${name}」にシークレットが含まれるため、数値として取得しません`)
  return value
}

function pageAddress({ page, mask }: Session): string {
  const { origin, pathname } = new URL(page.url())
  return origin + readablePath(mask(pathname))
}

function placesOf(page: Page, step: Step): ShotPlace[] {
  if (step.kind === 'extract')
    return [...step.fields].map(([name, field]) =>
      'cells' in field
        ? {
            place: page.locator(field.css),
            key: [name],
            rows: {
              limit: field.limit ?? Infinity,
              cells: field.cells.map((cell) => ({
                key: cell.name === null ? [name] : [name, cell.name],
                css: cell.css,
              })),
            },
          }
        : { place: locate(page, field.target), key: [name] },
    )
  return 'target' in step ? [{ place: locate(page, step.target) }] : []
}

function maskValue<T>(value: T, mask: Session['mask']): T
function maskValue(value: unknown, mask: Session['mask']): unknown {
  if (typeof value === 'string') return mask(value)
  if (Array.isArray(value)) return value.map((item) => maskValue(item, mask))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, maskValue(item, mask)]),
  )
}

function createShooter(session: Session, onShot: RunFlowOptions['onShot']) {
  let isStopped = !onShot
  return async (index: number, places: ShotPlace[] = []) => {
    if (isStopped) return
    try {
      onShot?.(index, await takeStepShot(session.page, session, places))
    } catch (error) {
      // 次の手順でも試し続けない: 撮れないページでは、手順のたびに時間切れを待つことになる
      isStopped = true
      console.error(error)
      session.detail('画面を撮れなかったため、このあとの画面は残しません')
    }
  }
}

async function runSteps(session: Session, { onStep, onShot }: RunFlowOptions) {
  const shoot = createShooter(session, onShot)
  let arrived: number | null = null
  for (const [index, step] of session.flow.steps.entries()) {
    onStep?.(index)
    const places = placesOf(session.page, step)
    if (places.length && !(await session.traffic.settle()))
      session.detail('通信が終わる前に進みました（古い内容かもしれません）')
    // 着いた直後に撮らない: 通信が続いていて、まだ中身のない画面になることが多い
    if (arrived !== null) await shoot(arrived)
    arrived = places.length ? null : index
    if (places.length && step.kind !== 'extract') await shoot(index, places)
    await runStep(step, session)
    // 値は読む前に撮らない: 遅れて出る要素がまだなく、値と違う画面が残ることがある
    if (step.kind === 'extract') await shoot(index, places)
  }
  if (arrived !== null) await shoot(arrived)
}

async function runStep(step: Step, session: Session) {
  const { page, flow, secrets, credentials, values, filled, detail } = session
  switch (step.kind) {
    case 'goto': {
      const status = await visit(page, flow.baseUrl + step.path)
      detail(`${status ?? ''} ${pageAddress(session)}「${await page.title()}」`.trim())
      return
    }
    case 'fill': {
      const field = locate(page, step.target)
      if (step.input.from === 'value') {
        await field.fill(step.input.text)
        return
      }
      const { from, name } = step.input
      const value = (from === 'secret' ? secrets[name] : credentials.get(name))!
      await fillSecret(field, value, flow.baseUrl, (element) => filled.push(element))
      return
    }
    case 'click':
      await locate(page, step.target).click()
      return
    case 'waitForUrl': {
      const { pathname } = new URL(step.path, flow.baseUrl)
      await page.waitForURL((url) => url.origin === flow.baseUrl && url.pathname === pathname)
      detail(pageAddress(session))
      return
    }
    case 'extract':
      for (const [name, field] of step.fields)
        values[name] =
          'cells' in field
            ? await extractList(session, name, field)
            : await extractValue(session, name, field)
  }
}

async function takeCovered(page: Page, mask: Session['mask'], filled: ElementHandle[]) {
  return page.screenshot({ mask: await coverSecrets(page, mask, filled) })
}

export async function runFlow(flow: Flow, options: RunFlowOptions): Promise<FlowOutcome> {
  const { secrets, credentials = new Map(), onDetail, stepTimeoutMs = 15_000 } = options
  const mask = flowMask(flow, secrets, credentials)
  const filled: ElementHandle[] = []
  let browser: Browser | undefined
  let page: Page | undefined
  try {
    browser = await openBrowser()
    page = await openPage(browser, stepTimeoutMs)
    const session: Session = {
      page,
      traffic: watchTraffic(page),
      flow,
      secrets,
      credentials,
      values: {},
      filled,
      mask,
      detail(text) {
        const masked = mask(text)
        onDetail?.(
          masked.length > maxDetailLength ? `${masked.slice(0, maxDetailLength)}…` : masked,
        )
      },
    }
    await runSteps(session, options)
    const values = Object.entries(session.values).map(([name, value]) => [
      name,
      maskValue(value, mask),
    ])
    return { status: 'succeeded', values: Object.fromEntries(values) }
  } catch (error) {
    const screenshot = page ? await takeCovered(page, mask, filled).catch(() => null) : null
    return { status: 'failed', error: mask(explain(error)), screenshot }
  } finally {
    await browser?.close().catch(console.error)
  }
}
