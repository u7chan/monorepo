import { validator } from 'hono/validator'
import type { ElementHandle, Page, Request } from 'playwright'
import { imageName } from '../../shared/image-name'
import type {
  Box,
  PageAction,
  PageControl,
  PageField,
  PageGroup,
  PageRow,
  RowValue,
  PageShot,
  PageText,
  PageView,
  TakenValues,
  Target,
} from '../../shared/types'
import { locate, openBrowser, openPage, visit, watchTraffic } from '../browser'
import type { Credentials } from '../credentials/credentials'
import { readActions } from '../flows/actions'
import { requiredCredentials } from '../flows/definition'
import { isLimit } from '../flows/fields'
import type { LoginSession } from '../logins'
import { createMask } from '../runs/secrets'
import { coverSecrets } from './cover'
import { takeRows, valueOf, type RowPlace } from './rows'
import { operate, OperationError, pickedPlace, type Secrecy } from './operate'

const maxHeight = 6000
const savedTimeoutMs = 3000

type SavedList = {
  css: string
  skip?: number
  limit: number | null
  cells: { css: string; many: boolean; required?: boolean }[]
}

type PageRequest = {
  id?: string | null
  fresh?: boolean
  url: string
  actions?: PageAction[]
  saved?: string[]
  lists?: SavedList[]
}

const isSavedList = (list: SavedList | null) =>
  typeof list?.css === 'string' &&
  (list.skip === undefined || isLimit(list.skip)) &&
  (list.limit === null || isLimit(list.limit)) &&
  Array.isArray(list.cells) &&
  list.cells.every(
    (cell) =>
      typeof cell?.css === 'string' &&
      typeof cell.many === 'boolean' &&
      ['undefined', 'boolean'].includes(typeof cell.required),
  )

export const validatePage = validator('json', (body: PageRequest, c) => {
  const url = typeof body?.url === 'string' ? URL.parse(body.url) : null
  if (!url || !['http:', 'https:'].includes(url.protocol))
    return c.json({ error: 'http:// か https:// で始まる URL を入れてください' }, 400)
  const actions = readActions(body.actions ?? [])
  if (!actions) return c.json({ error: '操作の内容が正しくありません' }, 400)
  const saved = body.saved ?? []
  if (!Array.isArray(saved) || !saved.every((css) => typeof css === 'string'))
    return c.json({ error: '値の場所の形が正しくありません' }, 400)
  const lists = body.lists ?? []
  if (!Array.isArray(lists) || !lists.every(isSavedList))
    return c.json({ error: '一覧の場所の形が正しくありません' }, 400)
  const id = typeof body.id === 'string' ? body.id : null
  return { id, fresh: body.fresh === true, url: url.href, actions, saved, lists }
})

type SavedPlace = { css: string; element: ElementHandle<Node> | null }

type SavedRows = SavedList & { rows: ElementHandle<Node>[] }

type Area = {
  width: number
  height: number
  places: SavedPlace[]
  lists: SavedRows[]
  chosen: ElementHandle<Node> | null
  prefix: string
}

type Collected = {
  texts: PageText[]
  groups: PageGroup[]
  controls: PageControl[]
  chosen: Box | null
}

function collectPlaces({
  width,
  height,
  places,
  lists,
  chosen,
  prefix,
}: Omit<Area, 'places' | 'lists' | 'chosen'> & {
  places: { css: string; element: Node | null }[]
  lists: (SavedList & { rows: Node[] })[]
  chosen: Node | null
}): Collected {
  const savedCss = new Map(places.map(({ css, element }) => [element, css]))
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

  type Group = { css: string; rows: Element[]; counts: Map<string, number[]> }
  const groups = new Map<Element, Map<string, Group | null>>()

  function groupOf(row: Element): Group | null {
    const parent = row.parentElement!
    const known = groups.get(parent) ?? new Map<string, Group | null>()
    groups.set(parent, known)
    const found = known.get(row.localName)
    if (found !== undefined) return found
    const rows = [...parent.children].filter(({ localName }) => localName === row.localName)
    const css = () => `${prefix}${selector(parent)} > ${CSS.escape(row.localName)}`
    const group = rows.length > 1 ? { css: css(), rows, counts: new Map() } : null
    known.set(row.localName, group)
    return group
  }

  function countIn({ rows, counts }: Group, css: string): number[] {
    const found = counts.get(css) ?? rows.map((row) => row.querySelectorAll(css).length)
    counts.set(css, found)
    return found
  }

  const coverage = (group: Group, css: string) => countIn(group, css).filter(Boolean).length

  // 一部の行だけのクラスを使わない: 「新着」などの印が付いた行しか取れなくなる
  const commonNames = (group: Group, node: Element, rest: string) =>
    names(node)
      .filter((name) => !name.startsWith('#') && name !== CSS.escape(node.localName))
      .map((name) => name + rest)
      .filter((css) => coverage(group, css) * 2 >= group.rows.length)
      .sort((a, b) => coverage(group, b) - coverage(group, a))

  function positionInRow(element: Element): string {
    const place = position(element)
    // 1 つだけでも番号を省かない: 兄弟の数が違う行どうしで書き方が変わり、同じ項目とみなせなくなる
    return place.includes(':nth-of-type') ? place : `${place}:nth-of-type(1)`
  }

  function cellSelector(group: Group, row: Element, element: Element): string {
    if (element === row) return ':scope'
    const isSingle = (css: string) => countIn(group, css).every((count) => count <= 1)
    let rest = ''
    for (let node = element; node !== row; node = node.parentElement!) {
      const all = names(node)
        .filter((name) => !name.startsWith('#'))
        .map((name) => name + rest)
      const tag = CSS.escape(node.localName) + rest
      const found = [...commonNames(group, node, rest), tag, ...all].find(isSingle)
      if (found) return found
      rest = ` > ${positionInRow(node)}${rest}`
    }
    return `:scope${rest}`
  }

  function manySelector(group: Group, row: Element, element: Element): string | undefined {
    const isRepeated = (css: string) => countIn(group, css).some((count) => count > 1)
    let rest = ''
    for (let node = element; node !== row; node = node.parentElement!) {
      const common = commonNames(group, node, rest)
      // 名前で 1 つに決まるなら、外側は調べない: 隣に並ぶだけの別の項目まで、同じ並びとみなしてしまう
      if (common.some((css) => !isRepeated(css))) return undefined
      const place = `${cellSelector(group, row, node.parentElement!)} > `
      const tag = CSS.escape(node.localName) + rest
      const found = [...common, tag].find((css) => isRepeated(place + css))
      if (found) {
        const counts = countIn(group, place + found)
        // 名前だけの場所をいつも使わない: 全部のリンクに付くクラスだと、並びの外のリンクまで混ざる
        const isSame = countIn(group, found).every((count, at) => count === counts[at])
        return isSame ? found : place + found
      }
      rest = ` > ${positionInRow(node)}${rest}`
    }
    return undefined
  }

  const savedRows = new Map<Element, PageRow[]>()
  for (const { css, rows, cells } of lists)
    rows.forEach((row, index) => {
      if (!(row instanceof Element)) return
      for (const { css: cell, many } of cells)
        for (const element of cell === ':scope' ? [row] : row.querySelectorAll(cell))
          savedRows.set(element, [
            ...(savedRows.get(element) ?? []),
            { css, index, cell, ...(many && { many: cell }) },
          ])
    })

  function rowsOf(element: Element): PageRow[] {
    const found = [...(savedRows.get(element) ?? [])]
    for (let row = element; row !== document.body; row = row.parentElement!) {
      const group = groupOf(row)
      if (!group) continue
      const cell = cellSelector(group, row, element)
      const many = manySelector(group, row, element)
      if (many || !found.some((item) => item.css === group.css && item.cell === cell))
        found.push({ css: group.css, index: group.rows.indexOf(row), cell, ...(many && { many }) })
    }
    return found
  }

  function area(shape: Element | Range) {
    const rect = shape.getBoundingClientRect()
    const x = rect.x + scrollX
    const y = rect.y + scrollY
    if (rect.width < 1 || rect.height < 1) return null
    if (x < 0 || y < 0 || x + rect.width > width || y + rect.height > height) return null
    return { x, y, width: rect.width, height: rect.height }
  }

  function controlKind(element: HTMLElement): PageControl['kind'] | null {
    if (element.matches(':disabled')) return null
    if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
      const isText = /^(textarea|text|search|tel|url|email|number|password)$/.test(element.type)
      if (isText) return element.readOnly ? null : 'fill'
      return /^(submit|button|image|reset|checkbox|radio)$/.test(element.type) ? 'click' : null
    }
    const roles = ['button', 'link', 'tab', 'menuitem', 'option', 'checkbox', 'radio', 'switch']
    if (element.matches('a[href], button, summary') || roles.includes(element.role ?? ''))
      return 'click'
    // タグと role だけで決めない: スクリプトで押せるようにしただけの要素が多い
    const isPointer = (node: Element | null) => node && getComputedStyle(node).cursor === 'pointer'
    const isSelect = element.matches('select, option, label:has(select)')
    return isPointer(element) && !isPointer(element.parentElement) && !isSelect ? 'click' : null
  }

  // type だけで見分けない: 「表示」を押すと、パスワード欄が text に変わるページが多い
  const isPassword = (element: HTMLElement) =>
    element instanceof HTMLInputElement &&
    (element.type === 'password' || element.autocomplete.includes('password'))

  function controlName(element: HTMLElement): string {
    const { labels, placeholder, value } = element as HTMLInputElement
    const names = [
      element.ariaLabel,
      labels?.[0]?.innerText,
      element.innerText,
      placeholder,
      element.matches('[type=submit], [type=button], [type=reset]') ? value : '',
      element.querySelector('img')?.alt,
      element.title,
    ]
    return names.find((name) => name?.trim())?.trim() ?? ''
  }

  const elements = [...document.body.querySelectorAll('*')].filter(
    (element): element is HTMLElement =>
      element instanceof HTMLElement &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
  )

  const controls = elements.flatMap((element) => {
    const kind = controlKind(element)
    const place = kind && area(element)
    if (!place) return []
    const css = prefix + selector(element)
    return [{ kind, name: controlName(element), css, password: isPassword(element), ...place }]
  })

  const texts = elements.flatMap((element) => {
    if (element instanceof HTMLImageElement) {
      const place = area(element)
      const src = element.currentSrc || element.src
      // data: などは返さない: 値にするファイル名がない
      if (!place || !/^https?:/.test(src)) return []
      const css = savedCss.get(element) ?? prefix + selector(element)
      return [{ text: src, image: true as const, css, rows: rowsOf(element), ...place }]
    }
    const hasOwnText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    )
    if (!hasOwnText) return []
    const range = document.createRange()
    range.selectNodeContents(element)
    const place = area(range)
    const text = element.innerText.trim()
    if (!text || !place) return []
    // css= にしない: 実行時に shadow root の中まで探し、ここで数えていない要素にも当たる
    const css = savedCss.get(element) ?? prefix + selector(element)
    return [{ text, css, rows: rowsOf(element), ...place }]
  })
  const groupRows = new Map<string, Node[]>()
  for (const known of groups.values())
    for (const group of known.values()) if (group) groupRows.set(group.css, group.rows)
  for (const { css, rows } of lists) groupRows.set(css, rows)
  const shownRows = new Map<string, Set<number>>()
  for (const { rows } of texts)
    for (const { css, index } of rows)
      shownRows.set(css, (shownRows.get(css) ?? new Set()).add(index))
  const pageGroups = [...groupRows].flatMap(([css, rows]) => {
    const places = rows.flatMap((row, index) => {
      const place = row instanceof Element && shownRows.get(css)?.has(index) ? area(row) : null
      return place ? [{ index, ...place }] : []
    })
    return places.length ? [{ css, rows: places }] : []
  })
  return {
    texts,
    groups: pageGroups.filter(
      ({ css, rows }) => rows.length > 1 || lists.some((list) => list.css === css),
    ),
    controls,
    chosen: chosen instanceof Element ? area(chosen) : null,
  }
}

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

function findSaved(page: Page, saved: string[], timeoutMs: number): Promise<SavedPlace[]> {
  return Promise.all(
    saved.map(async (css) => {
      const place = page.locator(css)
      try {
        await place.first().waitFor({ state: 'attached', timeout: timeoutMs })
        const elements = await place.elementHandles()
        return { css, element: elements.length === 1 ? elements[0]! : null }
      } catch {
        return { css, element: null }
      }
    }),
  )
}

async function findRows(page: Page, list: SavedList): Promise<SavedRows> {
  const rows = await page
    .locator(list.css)
    .elementHandles()
    .catch(() => [])
  return { ...list, rows }
}

async function readList(
  page: Page,
  { cells, ...list }: SavedList,
  timeoutMs: number,
): Promise<RowValue[][] | null> {
  const place: RowPlace = { ...list, cells: cells.map((cell) => ({ name: null, ...cell })) }
  try {
    const { rows } = await takeRows(page, '一覧', place, timeoutMs)
    return rows.map((row) =>
      row.map((taken) => (Array.isArray(taken) ? taken.map(valueOf) : taken && valueOf(taken))),
    )
  } catch {
    return null
  }
}

function readSaved(places: { css: string; element: Node | null }[]) {
  return places.map(({ css, element }) => ({
    css,
    taken: element && {
      content: (element as HTMLElement).innerText ?? element.textContent ?? '',
      image: element instanceof HTMLImageElement ? element.currentSrc || element.src : null,
    },
  }))
}

function belongsTo(page: Page, request: Request): boolean {
  try {
    return request.frame().page() === page
  } catch {
    // 新しいタブの最初の通信は、タブより先に届くことがある
    return false
  }
}

async function findTarget(page: Page, target: Target): Promise<ElementHandle<Node> | null> {
  const found = await locate(page, target)
    .elementHandles()
    .catch(() => [])
  return found.length === 1 ? found[0]! : null
}

async function takeShot(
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

type InspectOptions = {
  login?: LoginSession | null
  onResume?: (count: number) => void
  onShot?: (shot: PageShot) => void
  signal?: AbortSignal
}

const placesIn = (fields: PageField[]) => ({
  saved: fields.filter(({ list }) => !list).map(({ css }) => css),
  lists: fields.flatMap(({ css, list }) =>
    list
      ? [
          {
            css,
            skip: list.skip,
            limit: list.limit,
            cells: list.cells.map((cell) => ({
              css: cell.css,
              many: !!cell.many,
              required: cell.required,
            })),
          },
        ]
      : [],
  ),
})

export async function inspectPage(
  url: string,
  timeoutMs = 15_000,
  saved: string[] = [],
  actions: PageAction[] = [],
  credentials: Credentials = new Map(),
  savedLists: SavedList[] = [],
  { login = null, onResume, onShot, signal }: InspectOptions = {},
): Promise<PageView> {
  const used = requiredCredentials(actions).flatMap((name) => credentials.get(name) ?? [])
  const mask = createMask(used)
  const browser = await openBrowser()
  const operated: PageAction[] = []
  const onAbort = () => {
    // ここで状態を読まない: 読み終わるまでの間に、待っていた操作が実行される
    login?.keepCheckpoint()
    void browser.close().catch(console.error)
  }
  signal?.addEventListener('abort', onAbort)
  try {
    signal?.throwIfAborted()
    const resumed = await login?.resume(browser, timeoutMs)
    const page = resumed?.page ?? (await openPage(browser, timeoutMs))
    const traffic = resumed?.traffic ?? watchTraffic(page)
    if (!resumed) await visit(page, url)
    let settled = resumed?.settled ?? (await traffic.settle())
    const skipped = resumed ? login!.count : 0
    if (resumed) onResume?.(skipped)
    const secrecy: Secrecy = {
      origin: new URL(url).origin,
      credentials,
      mask,
      filled: [],
      isResumed: skipped > 0,
    }
    let opensTab = false
    page.on('popup', () => {
      opensTab = true
    })
    // popup だけで見分けない: 新しいタブが最初の応答を受け取るまで届かない
    page.context().on('request', (request) => {
      if (request.isNavigationRequest() && !belongsTo(page, request)) opensTab = true
    })
    const shots: PageShot[] = []
    const addShot = (shot: PageShot) => {
      shots.push(shot)
      onShot?.(shot)
    }
    const waitMs = Math.min(timeoutMs, savedTimeoutMs)
    const midway: TakenValues[] = []
    let isSound = true
    async function takeValues(saved: string[], savedLists: SavedList[]): Promise<TakenValues> {
      const places = await findSaved(page, saved, waitMs)
      const listValues = await Promise.all(savedLists.map((list) => readList(page, list, waitMs)))
      const lists = await Promise.all(savedLists.map((list) => findRows(page, list)))
      addShot({ ...(await takeShot(page, secrecy, { places, lists })), settled })
      const texts = (await page.evaluate(readSaved, places)).map(({ css, taken }) => ({
        css,
        text: taken && valueOf(taken),
      }))
      if (texts.some(({ text }) => text === null) || listValues.includes(null)) isSound = false
      return {
        saved: texts.map(({ css, text }) => ({ css, text: text && mask(text) })),
        lists: listValues.map(
          (rows) =>
            rows &&
            rows.map((row) =>
              row.map((value) => (Array.isArray(value) ? value.map(mask) : value && mask(value))),
            ),
        ),
      }
    }
    operated.push(...actions.slice(0, skipped))
    for (const action of actions.slice(skipped)) {
      signal?.throwIfAborted()
      await login?.checkpoint(page)
      if (action.kind === 'extract') {
        const { saved, lists } = placesIn(action.fields)
        midway.push(await takeValues(saved, lists))
        operated.push(action)
        continue
      }
      const target = 'target' in action ? action.target : undefined
      addShot({ ...(await takeShot(page, secrecy, { target })), settled })
      signal?.throwIfAborted()
      try {
        const readable = await operate(page, action, secrecy)
        settled = await traffic.settle()
        if (opensTab)
          throw new OperationError(
            '新しいタブが開く操作には対応していません。開いた先の URL から始めてください',
          )
        operated.push(readable)
        if (operated.length === login?.count) await login.arrive(page)
      } catch (error) {
        if (!(error instanceof OperationError)) throw error
        // 失敗として投げない: 止まった手順を直すには、その直前までの写真が要る
        const title = mask(await page.title())
        const stopped = mask(error.message)
        await login?.finish(false, page, { operated })
        return { title, shots, actions: operated, stopped, midway, saved: [], lists: [] }
      }
    }
    await login?.checkpoint(page)
    const last = await takeValues(saved, savedLists)
    await login?.finish(isSound, page, { operated })
    return {
      title: mask(await page.title()),
      shots,
      actions: operated,
      stopped: null,
      midway,
      ...last,
    }
  } catch (error) {
    if (!signal?.aborted) login?.drop()
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
    await browser.close().catch(console.error)
  }
}
