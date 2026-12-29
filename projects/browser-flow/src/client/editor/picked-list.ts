import type { PageCell, PageList, PageRow, PageText, RowValue } from '../../shared/types'

export type PickedCell = PageCell & { single?: string }

export type PickedList = Omit<PageList, 'cells'> & { cells: PickedCell[] }

type ListPlace = { css: string; list: PickedList }

export type ListPick = ListPlace & { rows?: RowValue[][] | null }

// 条件があるときは件数で区切らない: 条件に合わない行を除いてから数えるので、番号とずれる
const isTaken = ({ skip = 0, limit, cells }: PickedList, index: number) =>
  index >= skip &&
  (limit === null || cells.some(({ required }) => required) || index < skip + limit)

const rowIn = (source: PageText, { css, list }: ListPlace): PageRow | undefined =>
  source.rows.find((row) => row.css === css && isTaken(list, row.index))

export const isInList = (source: PageText, place: ListPlace) => rowIn(source, place) !== undefined

const isCell = (source: PageText, listCss: string, cellCss: string) =>
  source.rows.some(
    ({ css, cell, many }) => css === listCss && (cell === cellCss || many === cellCss),
  )

export const cellAt = (source: PageText, place: ListPlace): number =>
  isInList(source, place)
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

export function rowsIn(place: ListPlace, texts: PageText[]): [number, RowValue[]][] {
  const { cells, limit } = place.list
  const found = new Map<number, RowValue[]>()
  for (const source of texts) {
    const row = rowIn(source, place)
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
