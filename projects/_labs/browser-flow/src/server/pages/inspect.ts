import { validator } from 'hono/validator'
import type { Page } from 'playwright'
import type { PageText, PageView } from '../../shared/types'
import { openBrowser, openPage, settle, visit } from '../browser'

const maxHeight = 6000

export const validatePageUrl = validator('json', (body: { url: string }, c) => {
  const url = typeof body?.url === 'string' ? URL.parse(body.url) : null
  return url && ['http:', 'https:'].includes(url.protocol)
    ? { url: url.href }
    : c.json({ error: 'http:// か https:// で始まる URL を入れてください' }, 400)
})

function collectTexts({ width, height }: { width: number; height: number }): PageText[] {
  const isUnique = (css: string) => document.querySelectorAll(css).length === 1

  function names(element: Element): string[] {
    const tag = CSS.escape(element.localName)
    // 数字を含む名前は使わない: ビルドや表示のたびに変わる自動生成の名前が多い
    const stable = (name: string) => name && !/\d/.test(name)
    return [
      ...[element.id].filter(stable).map((id) => `#${CSS.escape(id)}`),
      ...[...element.classList].filter(stable).map((name) => `${tag}.${CSS.escape(name)}`),
      tag,
    ]
  }

  function position(element: Element): string {
    const siblings = [...(element.parentElement?.children ?? [])].filter(
      ({ localName }) => localName === element.localName,
    )
    const tag = CSS.escape(element.localName)
    return siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(element) + 1})` : tag
  }

  function selector(element: Element): string {
    let rest = ''
    for (let node: Element | null = element; node; node = node.parentElement) {
      const found = names(node).find((name) => isUnique(name + rest))
      if (found) return found + rest
      rest = ` > ${position(node)}${rest}`
    }
    return rest.slice(3)
  }

  return [...document.body.querySelectorAll('*')].flatMap((element) => {
    const hasOwnText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    )
    if (!hasOwnText || !(element instanceof HTMLElement)) return []
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return []
    const range = document.createRange()
    range.selectNodeContents(element)
    const rect = range.getBoundingClientRect()
    const x = rect.x + scrollX
    const y = rect.y + scrollY
    const text = element.innerText.trim()
    if (!text || rect.width < 1 || rect.height < 1) return []
    if (x < 0 || y < 0 || x + rect.width > width || y + rect.height > height) return []
    // css= にしない: 実行時に shadow root の中まで探し、ここで数えていない要素にも当たる
    const css = `css:light=${selector(element)}`
    return [{ text, css, x, y, width: rect.width, height: rect.height }]
  })
}

function cutPage(height: number): string[] {
  const elements = [document.documentElement, document.body]
  const styles = elements.map(({ style }) => style.cssText)
  const set = (element: HTMLElement, name: string, value: string) =>
    element.style.setProperty(name, value, 'important')
  set(document.documentElement, 'overflow', 'auto')
  set(document.body, 'height', `${height}px`)
  set(document.body, 'max-height', 'none')
  // hidden にしない: 先頭の余白の重なり方が変わり、横にはみ出した部分も消える
  set(document.body, 'overflow-x', 'visible')
  set(document.body, 'overflow-y', 'clip')
  return styles
}

function restorePage([root, body]: string[]) {
  document.documentElement.style.cssText = root!
  document.body.style.cssText = body!
}

// clip で範囲を絞るだけにしない: Chromium はページ全体の長さに応じて撮影に時間がかかる
async function shortenPage(page: Page, size: { width: number; height: number }, texts: PageText[]) {
  const styles = await page.evaluate(cutPage, size.height)
  const textsAfterCut = await page.evaluate(collectTexts, size)
  if (!Bun.deepEquals(texts, textsAfterCut)) await page.evaluate(restorePage, styles)
}

export async function inspectPage(url: string, timeoutMs = 15_000): Promise<PageView> {
  const browser = await openBrowser()
  try {
    const page = await openPage(browser, timeoutMs)
    await visit(page, url)
    await settle(page)
    const full = await page.evaluate(() => ({
      width: innerWidth,
      height: Math.max(innerHeight, document.documentElement.scrollHeight),
    }))
    const cropped = full.height > maxHeight
    const size = { width: full.width, height: cropped ? maxHeight : full.height }
    const texts = await page.evaluate(collectTexts, size)
    if (cropped) await shortenPage(page, size, texts)
    const image = await page.screenshot({
      fullPage: true,
      clip: { x: 0, y: 0, ...size },
      type: 'jpeg',
      quality: 75,
    })
    return {
      ...size,
      title: await page.title(),
      cropped,
      image: image.toString('base64'),
      texts,
    }
  } finally {
    await browser.close().catch(console.error)
  }
}
