import {
  chromium,
  errors,
  type Browser,
  type BrowserContextOptions,
  type ElementHandle,
  type Locator,
  type Page,
  type Request,
} from 'playwright'
import type { Target } from '../shared/types'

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

export async function openPage(
  browser: Browser,
  timeoutMs: number,
  storageState?: BrowserContextOptions['storageState'],
): Promise<Page> {
  const page = await browser.newPage({ locale: 'ja-JP', storageState })
  page.setDefaultTimeout(timeoutMs)
  return page
}

export async function visit(page: Page, url: string): Promise<number | null> {
  const response = await page.goto(url)
  if (response && !response.ok())
    throw new BrowserError(`ページが ${response.status()} を返しました`)
  return response?.status() ?? null
}

export function locate(page: Page, target: Target): Locator {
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

export async function fillSecret(
  field: Locator,
  value: string,
  origin: string,
  onFound: (element: ElementHandle) => void,
) {
  // Locator のまま入力しない: 入力できるのを待つ間にページが移ると、移動先で要素を探し直す
  const element = (await field.elementHandle())!
  if ((await element.evaluate(() => location.origin)) !== origin)
    throw new BrowserError('最初の URL と違うサイトに移動したため、入力を中止しました')
  onFound(element)
  await element.fill(value)
}

export type Traffic = ReturnType<typeof watchTraffic>

export function watchTraffic(page: Page) {
  const pending = new Set<Request>()
  let changedAt = 0
  const finish = (request: Request) => {
    if (pending.delete(request)) changedAt = performance.now()
  }
  page.on('request', (request) => {
    // EventSource は数えない: 接続が終わらず、正しい値にも打ち切りのログが残る
    if (request.resourceType() === 'eventsource') return
    pending.add(request)
    changedAt = performance.now()
  })
  page.on('requestfinished', finish)
  page.on('requestfailed', finish)
  return {
    // 時間切れを失敗にしない: 通信を続けるページは静かにならない
    // networkidle で待たない: ページごとに一度しか起きず、操作で始まった通信を待てない
    async settle(): Promise<boolean> {
      // 前の通信から数えない: waitForUrl などで時間が経つと、始まる直前の通信を待たずに進む
      changedAt = performance.now()
      const deadline = changedAt + settleMs
      while (performance.now() < deadline && !page.isClosed()) {
        if (!pending.size && performance.now() - changedAt >= quietMs) return true
        await Bun.sleep(50)
      }
      return false
    },
  }
}

export function explain(error: unknown, mask: (text: string) => string): string {
  if (error instanceof BrowserError) return mask(error.message)
  if (error instanceof errors.TimeoutError)
    return error.message.includes('intercepts pointer events')
      ? '別の要素が重なっていて押せませんでした'
      : '時間内に終わりませんでした'
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('strict mode violation')) return '条件に合う要素が複数あります'
  if (message.includes('Cannot type text into input[type=number]'))
    return 'この欄には数字だけを入力できます'
  if (/not attached to the DOM|Execution context was destroyed/.test(message))
    return '操作の途中でページが切り替わりました'
  // 先頭の行を取り出してから伏せない: 改行を含むシークレットは、途中で切れると見つけられない
  return mask(message).split('\n')[0]!
}
