import { chromium, errors, type Browser, type Page, type Request } from 'playwright'

const settleMs = 3000
const quietMs = 500

export class BrowserError extends Error {}

export async function openBrowser(): Promise<Browser> {
  try {
    return await chromium.launch()
  } catch (error) {
    console.error(error)
    throw new BrowserError('ブラウザーを起動できません。README の準備の手順を確認してください')
  }
}

export async function openPage(browser: Browser, timeoutMs: number): Promise<Page> {
  const page = await browser.newPage({ locale: 'ja-JP' })
  page.setDefaultTimeout(timeoutMs)
  return page
}

export async function visit(page: Page, url: string): Promise<number | null> {
  const response = await page.goto(url)
  if (response && !response.ok())
    throw new BrowserError(`ページが ${response.status()} を返しました`)
  return response?.status() ?? null
}

export async function settle(page: Page) {
  // 時間切れを失敗にしない: 通信を続けるページは networkidle にならない
  await page.waitForLoadState('networkidle', { timeout: settleMs }).catch(() => {})
}

export type Traffic = ReturnType<typeof watchTraffic>

export function watchTraffic(page: Page) {
  const pending = new Set<Request>()
  let changedAt = performance.now()
  const touch = () => {
    changedAt = performance.now()
  }
  const finish = (request: Request) => {
    pending.delete(request)
    touch()
  }
  page.on('request', (request) => {
    pending.add(request)
    touch()
  })
  page.on('requestfinished', finish)
  page.on('requestfailed', finish)
  return {
    touch,
    // networkidle で待たない: ページごとに一度しか起きず、操作で始まった通信を待てない
    async settle(): Promise<boolean> {
      const deadline = performance.now() + settleMs
      while (performance.now() < deadline) {
        if (!pending.size && performance.now() - changedAt >= quietMs) return true
        await Bun.sleep(50)
      }
      return false
    },
  }
}

export function explain(error: unknown): string {
  if (error instanceof BrowserError) return error.message
  if (error instanceof errors.TimeoutError) return '時間内に終わりませんでした'
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('strict mode violation')) return '条件に合う要素が複数あります'
  if (/not attached to the DOM|Execution context was destroyed/.test(message))
    return '操作の途中でページが切り替わりました'
  return message.split('\n')[0]!
}
