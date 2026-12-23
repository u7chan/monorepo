import type { Browser, Locator, Page } from 'playwright'
import type { Values } from '../../shared/types'
import {
  BrowserError,
  explain,
  openBrowser,
  openPage,
  visit,
  watchTraffic,
  type Traffic,
} from '../browser'
import {
  describeTarget,
  readablePath,
  type ExtractField,
  type Flow,
  type Step,
  type Target,
} from '../flows/definition'
import { flowMask, type Secrets } from './secrets'

export type FlowOutcome =
  | { status: 'succeeded'; values: Values }
  | { status: 'failed'; error: string; screenshot: Uint8Array | null }

export type RunFlowOptions = {
  secrets: Secrets
  onStep?: (index: number) => void
  onDetail?: (text: string) => void
  stepTimeoutMs?: number
}

const maxDetailLength = 300

type Session = {
  page: Page
  traffic: Traffic
  flow: Flow
  secrets: Secrets
  values: Values
  filled: Locator[]
  mask: (text: string) => string
  detail: (text: string) => void
}

function locate(page: Page, target: Target): Locator {
  switch (target.by) {
    case 'label':
      return page.getByLabel(target.label, { exact: true })
    case 'role':
      return page.getByRole(target.role as Parameters<Page['getByRole']>[0], {
        name: target.name,
        exact: true,
      })
    case 'text':
      return page.getByText(target.text, { exact: true })
    case 'css':
      return page.locator(target.css)
  }
}

export function readNumber(text: string): number | null {
  const normalized = text.normalize('NFKC').replaceAll('\u2212', '-')
  const [match, another] = normalized.matchAll(/-?[¥$]?\d[\d,]*(?:\.\d+)?/g)
  if (!match || another) return null
  const hasUnclearSign = /[-▲△▼]\s*\p{Sc}?\s*$/u.test(normalized.slice(0, match.index))
  return hasUnclearSign ? null : Number(match[0].replace(/[¥$,]/g, ''))
}

async function extract({ page, detail }: Session, name: string, { target, type }: ExtractField) {
  detail(`「${name}」を探す場所: ${describeTarget(target)}`)
  // 文字と HTML を別々に読まない: 間にページが書き換わると、ログが値の根拠にならない
  const { content, source } = await locate(page, target).evaluate((element) => ({
    content: (element as HTMLElement).innerText ?? element.textContent ?? '',
    source: element.outerHTML,
  }))
  detail(source)
  const text = content.trim()
  if (type === 'text') return text
  const value = readNumber(text)
  if (value === null) throw new BrowserError(`「${name}」を数値として読めません: ${text}`)
  return value
}

function pageAddress({ page, mask }: Session): string {
  const { origin, pathname } = new URL(page.url())
  return origin + readablePath(mask(pathname))
}

async function runStep(step: Step, session: Session) {
  const { page, traffic, flow, secrets, values, filled, detail } = session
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
        traffic.touch()
        return
      }
      // Locator のまま入力しない: 入力できるのを待つ間にページが移ると、移動先で要素を探し直す
      const element = (await field.elementHandle())!
      if ((await element.evaluate(() => location.origin)) !== flow.baseUrl)
        throw new BrowserError('baseUrl と違うサイトに移動したため、入力を中止しました')
      filled.push(field)
      await element.fill(secrets[step.input.name]!)
      traffic.touch()
      return
    }
    case 'click':
      await locate(page, step.target).click()
      traffic.touch()
      return
    case 'waitForUrl': {
      const { pathname } = new URL(step.path, flow.baseUrl)
      await page.waitForURL((url) => url.origin === flow.baseUrl && url.pathname === pathname)
      detail(pageAddress(session))
      return
    }
    case 'extract':
      if (!(await traffic.settle())) detail('通信が終わる前に取得しました（古い値かもしれません）')
      for (const [name, field] of step.fields) values[name] = await extract(session, name, field)
  }
}

export async function runFlow(
  flow: Flow,
  { secrets, onStep, onDetail, stepTimeoutMs = 15_000 }: RunFlowOptions,
): Promise<FlowOutcome> {
  const mask = flowMask(flow, secrets)
  const filled: Locator[] = []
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
    for (const [index, step] of flow.steps.entries()) {
      onStep?.(index)
      await runStep(step, session)
    }
    const values = Object.entries(session.values).map(([name, value]) => [
      name,
      typeof value === 'string' ? mask(value) : value,
    ])
    return { status: 'succeeded', values: Object.fromEntries(values) }
  } catch (error) {
    const screenshot = await page?.screenshot({ mask: filled }).catch(() => null)
    return { status: 'failed', error: mask(explain(error)), screenshot: screenshot ?? null }
  } finally {
    await browser?.close().catch(console.error)
  }
}
