import type { ElementHandle, Page } from 'playwright'
import { imageName } from '../../shared/image-name'
import type { PageShot, PageText, Target } from '../../shared/types'
import { locate } from '../browser'
import { collectPlaces, type Area, type SavedPlace, type SavedRows } from './collect'
import { coverSecrets } from './cover'
import { pickedPlace, type Secrecy } from './operate'

const maxHeight = 6000

const openedMark = 'data-browser-flow-opened'

const openedStyle = `
  [${openedMark}] {
    height: auto !important;
    max-height: none !important;
    bottom: auto !important;
    overflow: visible !important;
    &:not(body) { min-height: min-content !important }
  }
  [${openedMark}='fixed'] { position: absolute !important }`

type Scrolled = { element: Element; top: number; left: number }[]

function markInnerScroll(mark: string): Scrolled {
  // 普通にスクロールするページでは開かない: 規約の枠などが伸びて、欲しい値が下に押し出される
  if (document.documentElement.scrollHeight > innerHeight) return []
  const hiddenArea = (element: Element) =>
    (element.scrollHeight - element.clientHeight) * element.clientWidth
  const scroller = [...document.querySelectorAll('body, body :not(textarea)')]
    .filter(
      (element) =>
        ['auto', 'scroll'].includes(getComputedStyle(element).overflowY) &&
        hiddenArea(element) > 0 &&
        element.clientWidth * element.clientHeight > (innerWidth * innerHeight) / 2 &&
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
    )
    .sort((a, b) => hiddenArea(b) - hiddenArea(a))[0]
  const scrolled: Scrolled = []
  for (let element = scroller; element; element = element.parentElement ?? undefined) {
    scrolled.push({ element, top: element.scrollTop, left: element.scrollLeft })
    element.setAttribute(mark, getComputedStyle(element).position)
  }
  return scrolled
}

function restorePage(
  scrolled: Scrolled,
  { mark, sheets }: { mark: string; sheets: CSSStyleSheet[] },
) {
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
    (sheet) => !sheets.includes(sheet),
  )
  for (const { element } of scrolled) element.removeAttribute(mark)
  for (const { element, top, left } of scrolled)
    element.scrollTo({ top, left, behavior: 'instant' })
}

function closeIfBroken(sheet: CSSStyleSheet, mark: string) {
  const scroller = [...document.querySelectorAll(`[${mark}]`)].at(-1)
  if (!scroller) return
  const isOpened = document.documentElement.scrollHeight > innerHeight
  if (!isOpened || scroller.getBoundingClientRect().top < 0) sheet.replaceSync('')
}

const steadyStyle = '*, ::before, ::after { transition: none !important }'

function addStyleSheet(css: string): CSSStyleSheet {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  return sheet
}

function cutPage(sheet: CSSStyleSheet, { steady, height }: { steady: string; height: number }) {
  // overflow を hidden にしない: 先頭の余白の重なり方が変わり、横にはみ出した部分も消える
  sheet.replaceSync(`${steady}
    :root { overflow: auto !important }
    :root > body {
      height: ${height}px !important;
      max-height: none !important;
      overflow-x: visible !important;
      overflow-y: clip !important;
    }`)
  const body = getComputedStyle(document.body)
  const isApplied =
    body.height === `${height}px` &&
    body.maxHeight === 'none' &&
    body.overflowX === 'visible' &&
    body.overflowY === 'clip'
  // 文字の位置の比較に任せない: ページ側の !important に負けると、位置は同じまま写真だけが欠ける
  if (!isApplied) sheet.replaceSync(steady)
}

function isSameLayout(before: PageText[], after: PageText[]): boolean {
  // 完全な一致にしない: ページ自身のわずかな動きでも、遅い撮り方に戻ってしまう
  const isNear = (a: number, b: number) => Math.abs(a - b) <= 2
  return (
    before.length === after.length &&
    before.every(({ css, x, y }, index) => {
      const moved = after[index]!
      return css === moved.css && isNear(x, moved.x) && isNear(y, moved.y)
    })
  )
}

async function findTarget(page: Page, target: Target): Promise<ElementHandle<Node> | null> {
  const found = await locate(page, target)
    .elementHandles()
    .catch(() => [])
  return found.length === 1 ? found[0]! : null
}

export async function takeShot(
  page: Page,
  secrecy: Secrecy,
  {
    places = [],
    lists = [],
    target,
  }: { places?: SavedPlace[]; lists?: SavedRows[]; target?: Target },
): Promise<Omit<PageShot, 'settled'>> {
  const { mask } = secrecy
  const element = target ? await findTarget(page, target) : null
  // 画面を縦に広げて済ませない: 100vh の要素まで伸び、実行時にはない文字が読み込まれることもある
  const scrolled = await page.evaluateHandle(markInnerScroll, openedMark)
  const openedSheet = await page.evaluateHandle(addStyleSheet, openedStyle)
  await openedSheet.evaluate(closeIfBroken, openedMark)
  const full = await page.evaluate(() => ({
    width: innerWidth,
    height: Math.max(innerHeight, document.documentElement.scrollHeight),
  }))
  const cropped = full.height > maxHeight
  const size = { width: full.width, height: cropped ? maxHeight : full.height }
  const sheet = cropped ? await page.evaluateHandle(addStyleSheet, steadyStyle) : null
  const area: Area = { ...size, places, lists, chosen: element, prefix: pickedPlace }
  const { texts, groups, controls, chosen } = await page.evaluate(collectPlaces, area)
  if (sheet) {
    // clip で範囲を絞るだけにしない: Chromium はページ全体の長さに応じて撮影に時間がかかる
    await sheet.evaluate(cutPage, { steady: steadyStyle, height: maxHeight })
    if (!isSameLayout(texts, (await page.evaluate(collectPlaces, area)).texts))
      await sheet.evaluate((target, css) => target.replaceSync(css), steadyStyle)
  }
  const image = await page.screenshot({
    fullPage: true,
    clip: { x: 0, y: 0, ...size },
    type: 'jpeg',
    quality: 75,
    mask: await coverSecrets(page, secrecy),
    maskColor: '#767676',
  })
  // 開いたまま次へ進まない: 実行時とは違う配置のページを操作することになる
  const sheets = sheet ? [openedSheet, sheet] : [openedSheet]
  await scrolled.evaluate(restorePage, { mark: openedMark, sheets })
  const hasSecret = ({ css }: { css: string }) => mask(css) !== css
  const named = texts
    .map((item) => (item.image ? { ...item, text: imageName(item.text) } : item))
    .filter(({ text }) => text)
  return {
    ...size,
    cropped,
    image: image.toString('base64'),
    texts: named
      .filter((item) => !hasSecret(item))
      .map((item) => ({
        ...item,
        text: mask(item.text),
        rows: item.rows.filter((row) =>
          [row.css, row.cell, row.many ?? ''].every((css) => mask(css) === css),
        ),
      })),
    groups: groups.filter((item) => !hasSecret(item)),
    controls: controls
      .filter((item) => !hasSecret(item))
      .map((item) => ({ ...item, name: mask(item.name) })),
    chosen,
  }
}
