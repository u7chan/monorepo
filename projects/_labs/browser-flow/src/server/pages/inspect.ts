import { validator } from 'hono/validator'
import type { PageText, PageView } from '../../shared/types'
import { openBrowser, openPage, visit } from '../browser'

const maxHeight = 6000
const settleMs = 3000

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
    return [{ text, css: selector(element), x, y, width: rect.width, height: rect.height }]
  })
}

export async function inspectPage(url: string, timeoutMs = 15_000): Promise<PageView> {
  const browser = await openBrowser()
  try {
    const page = await openPage(browser, timeoutMs)
    await visit(page, url)
    // 時間切れを失敗にしない: 通信を続けるページは networkidle にならない
    await page.waitForLoadState('networkidle', { timeout: settleMs }).catch(() => {})
    const full = await page.evaluate(() => ({
      width: innerWidth,
      height: Math.max(innerHeight, document.documentElement.scrollHeight),
    }))
    const size = { width: full.width, height: Math.min(full.height, maxHeight) }
    const texts = await page.evaluate(collectTexts, size)
    const image = await page.screenshot({
      fullPage: true,
      clip: { x: 0, y: 0, ...size },
      type: 'jpeg',
      quality: 75,
    })
    return {
      ...size,
      title: await page.title(),
      cropped: full.height > maxHeight,
      image: image.toString('base64'),
      texts,
    }
  } finally {
    await browser.close().catch(console.error)
  }
}
