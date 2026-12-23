import { chromium, errors, type Browser, type Locator, type Page } from 'playwright'
import type { Values } from '../../shared/types'
import {
  requiredSecrets,
  type ExtractField,
  type Flow,
  type Step,
  type Target,
} from '../flows/definition'
import { maskSecrets, type Secrets } from './secrets'

export type FlowOutcome =
  | { status: 'succeeded'; values: Values }
  | { status: 'failed'; error: string; screenshot: Uint8Array | null }

export type RunFlowOptions = {
  secrets: Secrets
  onStep?: (index: number) => void
  stepTimeoutMs?: number
}

class StepError extends Error {}

type Session = { page: Page; flow: Flow; secrets: Secrets; values: Values; filled: Locator[] }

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

async function extract(page: Page, name: string, { target, type }: ExtractField) {
  const text = (await locate(page, target).innerText()).trim()
  if (type === 'text') return text
  const value = readNumber(text)
  if (value === null) throw new StepError(`「${name}」を数値として読めません: ${text}`)
  return value
}

async function runStep(step: Step, { page, flow, secrets, values, filled }: Session) {
  switch (step.kind) {
    case 'goto': {
      const response = await page.goto(flow.baseUrl + step.path)
      if (response && !response.ok())
        throw new StepError(`ページが ${response.status()} を返しました`)
      return
    }
    case 'fill': {
      const field = locate(page, step.target)
      // Locator のまま入力しない: 入力できるのを待つ間にページが移ると、移動先で要素を探し直す
      const element = (await field.elementHandle())!
      if ((await element.evaluate(() => location.origin)) !== flow.baseUrl)
        throw new StepError('baseUrl と違うサイトに移動したため、入力を中止しました')
      filled.push(field)
      await element.fill(secrets[step.secret]!)
      return
    }
    case 'click':
      await locate(page, step.target).click()
      return
    case 'waitForUrl': {
      const { pathname } = new URL(step.path, flow.baseUrl)
      await page.waitForURL((url) => url.origin === flow.baseUrl && url.pathname === pathname)
      return
    }
    case 'extract':
      for (const [name, field] of step.fields) values[name] = await extract(page, name, field)
  }
}

function explain(error: unknown): string {
  if (error instanceof StepError) return error.message
  if (error instanceof errors.TimeoutError) return '時間内に終わりませんでした'
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('strict mode violation')) return '条件に合う要素が複数あります'
  if (/not attached to the DOM|Execution context was destroyed/.test(message))
    return '操作の途中でページが切り替わりました'
  return message.split('\n')[0]!
}

async function launch(): Promise<Browser> {
  try {
    return await chromium.launch()
  } catch (error) {
    console.error(error)
    throw new StepError('ブラウザーを起動できません。README の準備の手順を確認してください')
  }
}

export async function runFlow(
  flow: Flow,
  { secrets, onStep, stepTimeoutMs = 15_000 }: RunFlowOptions,
): Promise<FlowOutcome> {
  const secretValues = requiredSecrets(flow).flatMap((name) => secrets[name] ?? [])
  const mask = (text: string) => maskSecrets(text, secretValues)
  const filled: Locator[] = []
  let browser: Browser | undefined
  let page: Page | undefined
  try {
    browser = await launch()
    page = await browser.newPage({ locale: 'ja-JP' })
    page.setDefaultTimeout(stepTimeoutMs)
    const session: Session = { page, flow, secrets, values: {}, filled }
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
