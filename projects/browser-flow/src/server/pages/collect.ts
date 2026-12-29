import type { ElementHandle } from 'playwright'
import type { Box, PageControl, PageGroup, PageRow, PageText } from '../../shared/types'
import type { SavedList } from './request'

export type SavedPlace = { css: string; element: ElementHandle<Node> | null }

export type SavedRows = SavedList & { rows: ElementHandle<Node>[] }

export type Area = {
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

export function collectPlaces({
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
