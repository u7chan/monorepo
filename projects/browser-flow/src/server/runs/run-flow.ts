import type { Browser, Page } from 'playwright'
import type { PageField, PageFlow, PageList, StepDetail, Value, Values } from '../../shared/types'
import { keysOf } from '../../shared/fields'
import {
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
import { readablePath } from '../../shared/describe'
import { originOf, stepsOf, type Step } from '../flows/definition'
import { coverSecrets, type Entered } from '../pages/cover'
import { takeRows, valueOf, type Taken } from '../pages/rows'
import type { LoginSession } from '../logins'
import { createMask } from './secrets'
import { takeStepShot, type ShotPlace, type TakenShot } from './shots'

export type FlowOutcome =
  | { status: 'succeeded'; values: Values }
  | { status: 'failed'; error: string; screenshot: Uint8Array | null }
  | { status: 'stopped' }

export type RunFlowOptions = {
  credentials?: Credentials
  login?: LoginSession | null
  onStep?: (index: number) => void
  onDetail?: (detail: StepDetail) => void
  onRestart?: () => void
  onSucceed?: () => void
  onShot?: (index: number, shot: TakenShot) => void
  stepTimeoutMs?: number
  signal?: AbortSignal
}

const maxDetailLength = 300
const maxLoggedRows = 3

// {} にしない: __proto__ という名前のとき、共通の原型に値を書き込んでしまう
const emptyValues = <T>(): Record<string, T> => Object.create(null)

type Session = Entered & {
  page: Page
  traffic: Traffic
  flow: PageFlow
  credentials: Credentials
  values: Values
  detail: (detail: StepDetail) => void
  failure: string | null
}

function groupIn(values: Values, name: string): Values {
  const group = values[name]
  if (typeof group === 'object' && !Array.isArray(group)) return group
  return (values[name] = emptyValues<Value>())
}

async function extractValue(session: Session, { name, css }: PageField) {
  const { page, detail } = session
  detail(`「${name}」を探す場所: ${css}`)
  // 文字と HTML を別々に読まない: 間にページが書き換わると、ログが値の根拠にならない
  const taken = await page.locator(css).evaluate((element) => ({
    content: (element as HTMLElement).innerText ?? element.textContent ?? '',
    source: element.outerHTML,
    inner: element.textContent ?? '',
    image: element instanceof HTMLImageElement ? element.currentSrc || element.src : null,
  }))
  return readValue(session, taken, { key: name })
}

async function extractList(session: Session, { name, css }: PageField, list: PageList) {
  const { page, detail } = session
  detail(`「${name}」の行を探す場所: ${css}`)
  const cells = list.cells.map((cell) => ({
    name: list.plain ? null : cell.name,
    css: cell.css,
    many: cell.many ?? false,
    required: cell.required,
  }))
  const { rows, dropped } = await takeRows(page, name, {
    css,
    skip: list.skip,
    limit: list.limit,
    cells,
  })
  if (list.skip) detail(`先頭の ${list.skip} 行を飛ばします`)
  if (dropped) {
    const names = list.cells
      .filter(({ required }) => required)
      .map((cell) => `「${cell.name || name}」`)
    detail(`${names.join('')}がない ${dropped} 行を飛ばします`)
  }
  detail(`${rows.length} 行を取得します`)
  const values = rows.map((row, index) =>
    row.map((taken, at) => {
      const place =
        index < maxLoggedRows ? { key: cells[at]!.name ?? name, row: index + 1 } : undefined
      if (place && (!taken || (Array.isArray(taken) && !taken.length)))
        detail({ ...place, source: null })
      if (!taken) return null
      const read = (item: Taken) => readValue(session, item, place)
      return Array.isArray(taken) ? taken.map(read) : read(taken)
    }),
  )
  if (rows.length > maxLoggedRows)
    detail(`${maxLoggedRows + 1} 行目からは、HTML をログに残しません`)
  if (list.plain) return values.map(([value]) => value ?? null)
  return values.map((row) =>
    Object.fromEntries(list.cells.map((cell, at) => [cell.name, row[at] ?? null])),
  )
}

function readValue(
  { mask, detail }: Session,
  taken: Taken,
  place?: { key: string; row?: number },
): string {
  const { content, source, inner } = taken
  const value = valueOf(taken)
  if (!place) return value
  const isSecret = [value, content, inner].some((text) => mask(text) !== text)
  // HTML の中の一致だけを伏せて済ませない: タグで分かれた値は一致せず、そのまま残る
  // HTML だけで済ませない: picture などで選ばれた画像の名前は、img の HTML に出ないことがある
  const image = !isSecret && taken.image !== null && value ? { image: value } : {}
  detail({ ...place, source: isSecret ? '***' : source, ...image })
  return value
}

function pageAddress({ page, mask }: Session): string {
  const { origin, pathname } = new URL(page.url())
  return origin + readablePath(mask(pathname))
}

function placesOf(page: Page, step: Step): ShotPlace[] {
  if (step.kind === 'extract') {
    const keys = keysOf(step)
    return step.fields.map(({ css, list }, index) => ({
      place: page.locator(css),
      key: keys[index],
      ...(list && {
        rows: {
          skip: list.skip ?? 0,
          limit: list.limit ?? Infinity,
          required: list.cells.flatMap(({ css, required }) => (required ? [css] : [])),
          cells: list.cells.map((cell) => ({
            key: list.plain ? keys[index]! : [...keys[index]!, cell.name],
            css: cell.css,
          })),
        },
      }),
    }))
  }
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

function createShooter(session: Session, { onShot, signal }: RunFlowOptions) {
  let isStopped = !onShot
  return async (index: number, places: ShotPlace[] = []) => {
    if (isStopped) return
    try {
      onShot?.(index, await takeStepShot(session.page, session, places))
    } catch (error) {
      signal?.throwIfAborted()
      // 次の手順でも試し続けない: 撮れないページでは、手順のたびに時間切れを待つことになる
      isStopped = true
      console.error(error)
      session.detail('画面を撮れなかったため、このあとの画面は残しません')
    }
  }
}

async function runSteps(session: Session, options: RunFlowOptions) {
  const { login, onStep, signal } = options
  const shoot = createShooter(session, options)
  let arrived: number | null = null
  for (const [index, step] of stepsOf(session.flow).entries()) {
    signal?.throwIfAborted()
    onStep?.(index)
    if (!index && session.failure !== null) session.detail(session.failure)
    if (session.isResumed && index <= login!.count) {
      session.detail(
        index
          ? 'ログイン済みなので、飛ばしました'
          : `ログイン済みの状態で ${pageAddress(session)} を開きました`,
      )
      arrived = index
      continue
    }
    if (!index && login?.hasExpired())
      session.detail('前のログインが使えなかったため、ログインからやり直します')
    const places = placesOf(session.page, step)
    if (index && !(await session.traffic.settle()))
      session.detail('通信が終わる前に進みました（古い内容かもしれません）')
    // 着いた直後に撮らない: 通信が続いていて、まだ中身のない画面になることが多い
    if (arrived !== null) await shoot(arrived)
    arrived = places.length ? null : index
    if (places.length && step.kind !== 'extract') await shoot(index, places)
    await runStep(step, session)
    if (index === login?.count) {
      await session.traffic.settle()
      await login.arrive(session.page)
      await login.checkpoint(session.page)
    }
    // 値は読む前に撮らない: 遅れて出る要素がまだなく、値と違う画面が残ることがある
    if (step.kind === 'extract') await shoot(index, places)
  }
  if (arrived !== null) await shoot(arrived)
}

async function runStep(step: Step, session: Session) {
  const { page, flow, credentials, values, filled, detail } = session
  switch (step.kind) {
    case 'goto': {
      const status = await visit(page, step.url)
      detail(`${status ?? ''} ${pageAddress(session)}「${await page.title()}」`.trim())
      return
    }
    case 'fill': {
      const field = locate(page, step.target)
      if ('text' in step) {
        await field.fill(step.text)
        return
      }
      const value = credentials.get(step.credential)!
      await fillSecret(field, value, originOf(flow), (element) => filled.push(element))
      return
    }
    case 'click':
      await locate(page, step.target).click()
      return
    case 'extract': {
      const taken = step.group === undefined ? values : groupIn(values, step.group)
      for (const field of step.fields)
        taken[field.name] = field.list
          ? await extractList(session, field, field.list)
          : await extractValue(session, field)
    }
  }
}

async function takeCovered(page: Page, entered: Entered) {
  return page.screenshot({ mask: await coverSecrets(page, entered) })
}

export async function runFlow(flow: PageFlow, options: RunFlowOptions): Promise<FlowOutcome> {
  const { login, onStep, onRestart, signal } = options
  let step = 0
  const first = await attempt(flow, {
    ...options,
    onStep(index) {
      step = index
      onStep?.(index)
    },
  })
  if (first.outcome.status === 'succeeded') return first.outcome
  if (signal?.aborted) return { status: 'stopped' }
  // ログインから始めた失敗ではやり直さない: 間違ったパスワードを繰り返すと、アカウントがロックされる
  if (first.outcome.status === 'stopped' || !first.isResumed || !login?.retries)
    return first.outcome
  login.restart()
  onRestart?.()
  const failure = `前のログインで始めると、手順 ${step + 1} で失敗したため、最初からやり直します: ${first.outcome.error}`
  const { outcome } = await attempt(flow, options, failure)
  return signal?.aborted && outcome.status === 'failed' ? { status: 'stopped' } : outcome
}

async function attempt(
  flow: PageFlow,
  options: RunFlowOptions,
  failure: string | null = null,
): Promise<{ outcome: FlowOutcome; isResumed: boolean }> {
  const { credentials = new Map(), login, onDetail, stepTimeoutMs = 15_000, signal } = options
  const mask = createMask([...credentials.values()])
  const entered: Entered = { mask, filled: [], isResumed: false }
  let browser: Browser | undefined
  let page: Page | undefined
  const onAbort = () => {
    // 今の操作が終わるのを待たない: 待つ間に、送信などの次の操作まで進む
    void browser?.close().catch(console.error)
  }
  signal?.addEventListener('abort', onAbort)
  try {
    signal?.throwIfAborted()
    browser = await openBrowser()
    signal?.throwIfAborted()
    const resumed = await login?.resume(browser, stepTimeoutMs)
    entered.isResumed = !!resumed
    page = resumed?.page ?? (await openPage(browser, stepTimeoutMs))
    const session: Session = {
      ...entered,
      page,
      traffic: resumed?.traffic ?? watchTraffic(page),
      flow,
      credentials,
      values: emptyValues(),
      failure,
      detail(entry) {
        const cover = (text: string) => {
          const masked = mask(text)
          return masked.length > maxDetailLength ? `${masked.slice(0, maxDetailLength)}…` : masked
        }
        if (typeof entry === 'string') return onDetail?.(cover(entry))
        const { key, source, image } = entry
        onDetail?.({
          ...entry,
          key: cover(key),
          source: source && cover(source),
          ...(image !== undefined && { image: cover(image) }),
        })
      },
    }
    await runSteps(session, options)
    await login?.finish(true, page, { signal })
    signal?.throwIfAborted()
    // ブラウザーを閉じ終わるまで待たない: 覚えたログインと、中止したという結果が食い違う
    signal?.removeEventListener('abort', onAbort)
    options.onSucceed?.()
    const values = Object.entries(session.values).map(([name, value]) => [
      name,
      maskValue(value, mask),
    ])
    return {
      outcome: { status: 'succeeded', values: Object.fromEntries(values) },
      isResumed: entered.isResumed,
    }
  } catch (error) {
    let screenshot: Uint8Array | null = null
    if (page && !signal?.aborted) screenshot = await takeCovered(page, entered).catch(() => null)
    if (page && !signal?.aborted) await login?.finish(false, page, { signal })
    if (signal?.aborted) {
      // ログイン済みで始めたなら覚え直さない: 進まずに中止したときも、次に同じ状態で始めてしまう
      if (entered.isResumed) login?.drop()
      else login?.keepCheckpoint()
      return { outcome: { status: 'stopped' }, isResumed: entered.isResumed }
    }
    return {
      outcome: { status: 'failed', error: mask(explain(error)), screenshot },
      isResumed: entered.isResumed,
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    await browser?.close().catch(console.error)
  }
}
