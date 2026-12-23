import type { Browser, ElementHandle, Page } from 'playwright'
import { describeTarget } from '../../shared/describe'
import type { Target, Values } from '../../shared/types'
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
import { readablePath, type ExtractField, type Flow, type Step } from '../flows/definition'
import { coverSecrets } from '../pages/cover'
import { flowMask, type Secrets } from './secrets'
import { takeStepShot, type TakenShot } from './shots'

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

async function extract(
  { page, mask, detail }: Session,
  name: string,
  { target, type }: ExtractField,
) {
  detail(`「${name}」を探す場所: ${describeTarget(target)}`)
  // 文字と HTML を別々に読まない: 間にページが書き換わると、ログが値の根拠にならない
  const { content, source, inner } = await locate(page, target).evaluate((element) => ({
    content: (element as HTMLElement).innerText ?? element.textContent ?? '',
    source: element.outerHTML,
    inner: element.textContent ?? '',
  }))
  const hasSecret = (value: string) => mask(value) !== value
  const text = content.trim()
  const value = readNumber(text)
  // 数値にしたあとだけで調べない: 先頭の 0 が消え、シークレットと一致しなくなる
  const isSecret = [content, inner, String(value)].some(hasSecret)
  // HTML の中の一致だけを伏せて済ませない: タグで分かれた値は一致せず、そのまま残る
  detail(isSecret ? '***' : source)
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

function targetsOf(step: Step): Target[] {
  if (step.kind === 'extract') return [...step.fields.values()].map(({ target }) => target)
  return 'target' in step ? [step.target] : []
}

function createShooter(session: Session, onShot: RunFlowOptions['onShot']) {
  let isStopped = !onShot
  return async (index: number, targets: Target[] = []) => {
    if (isStopped) return
    try {
      onShot?.(index, await takeStepShot(session.page, session, targets))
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
    const targets = targetsOf(step)
    if (targets.length && !(await session.traffic.settle()))
      session.detail('通信が終わる前に進みました（古い内容かもしれません）')
    // 着いた直後に撮らない: 通信が続いていて、まだ中身のない画面になることが多い
    if (arrived !== null) await shoot(arrived)
    arrived = targets.length ? null : index
    if (targets.length && step.kind !== 'extract') await shoot(index, targets)
    await runStep(step, session)
    // 値は読む前に撮らない: 遅れて出る要素がまだなく、値と違う画面が残ることがある
    if (step.kind === 'extract') await shoot(index, targets)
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
      for (const [name, field] of step.fields) values[name] = await extract(session, name, field)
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
      typeof value === 'string' ? mask(value) : value,
    ])
    return { status: 'succeeded', values: Object.fromEntries(values) }
  } catch (error) {
    const screenshot = page ? await takeCovered(page, mask, filled).catch(() => null) : null
    return { status: 'failed', error: mask(explain(error)), screenshot }
  } finally {
    await browser?.close().catch(console.error)
  }
}
