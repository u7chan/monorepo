import type { PageCell, PageList, PageText, RowValue } from '../../shared/types'

export type PickedCell = PageCell & { single?: string }

export type PickedList = Omit<PageList, 'cells'> & { cells: PickedCell[] }

type ListPlace = { css: string; list: PickedList }

export type ListPick = ListPlace & { rows?: RowValue[][] | null }

const hasCondition = ({ cells }: PickedList) => cells.some(({ required }) => required)

const isInRange = ({ skip = 0, limit }: PickedList, index: number) =>
  index >= skip && (limit === null || index < skip + limit)

const keptRows = new WeakMap<PickedList, { css: string; texts: PageText[]; rows: Set<number> }>()

export function isKept(place: ListPlace, index: number, texts: PageText[]): boolean {
  const { css, list } = place
  if (!hasCondition(list)) return isInRange(list, index)
  let kept = keptRows.get(list)
  // 毎回は数えない: 写真の文字ごとに呼ばれ、長い一覧では文字数の 2 乗の時間がかかる
  if (kept?.texts !== texts || kept.css !== css) {
    kept = { css, texts, rows: new Set(rowsIn(place, texts).map(([row]) => row)) }
    keptRows.set(list, kept)
  }
  return kept.rows.has(index)
}

export const isInList = (source: PageText, place: ListPlace, texts: PageText[]) =>
  source.rows.some(({ css, index }) => css === place.css && isKept(place, index, texts))

const isCell = (source: PageText, listCss: string, cellCss: string) =>
  source.rows.some(
    ({ css, cell, many }) => css === listCss && (cell === cellCss || many === cellCss),
  )

export const cellAt = (source: PageText, place: ListPlace, texts: PageText[]): number =>
  isInList(source, place, texts)
    ? place.list.cells.findIndex((cell) => isCell(source, place.css, cell.css))
    : -1

export function cellOf({ rows }: PageText, listCss: string): Pick<PageCell, 'css' | 'many'> | null {
  const found = rows.filter(({ css }) => css === listCss)
  // 先頭の候補をそのまま使わない: 保存済みの複数用の場所だと、1 つの値としては実行できない
  const row = found.find(({ cell, many }) => cell !== many) ?? found[0]
  if (!row) return null
  return { css: row.cell, ...(row.cell === row.many && { many: true }) }
}

export function otherCell(
  { css, list }: ListPlace,
  at: number,
  texts: PageText[],
): string | undefined {
  const cell = list.cells[at]!
  const rows = texts.flatMap((text) => text.rows).filter((row) => row.css === css && row.many)
  const found = rows.filter((row) => row.many === cell.css && row.cell !== cell.css)
  return cell.many
    ? (found.find((row) => row.cell === cell.single) ?? found[0])?.cell
    : rows.find((row) => row.cell === cell.css && row.many !== cell.css)?.many
}

export const listRows = ({ rows, ...place }: ListPick, texts: PageText[]): RowValue[][] | null =>
  rows === undefined ? rowsIn(place, texts).map(([, values]) => values) : rows

function rowsIn(place: ListPlace, texts: PageText[]): [number, RowValue[]][] {
  const { skip = 0, limit, cells } = place.list
  const isCounted = (index: number) =>
    hasCondition(place.list) ? index >= skip : isInRange(place.list, index)
  const found = new Map<number, RowValue[]>()
  for (const source of texts) {
    const row = source.rows.find(({ css, index }) => css === place.css && isCounted(index))
    if (!row) continue
    const values = found.get(row.index) ?? cells.map(({ many }) => (many ? [] : null))
    found.set(row.index, values)
    cells.forEach((cell, at) => {
      if (!isCell(source, place.css, cell.css)) return
      const value = values[at]
      if (Array.isArray(value)) value.push(source.text)
      else values[at] = source.text
    })
  }
  return [...found]
    .filter(([, values]) => cells.every(({ required }, at) => !required || values[at]?.length))
    .sort(([a], [b]) => a - b)
    .slice(0, limit ?? undefined)
}
