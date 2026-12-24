import type { PageList, PageRow, PageText, RowValue } from '../../shared/types'

type ListPlace = { css: string; list: PageList }

export type ListPick = ListPlace & { rows?: RowValue[][] | null }

export type ListOption = { css: string; cell: string; count: number }

const maxOptions = 3

const rowIn = (source: PageText, { css, list }: ListPlace): PageRow | undefined =>
  source.rows.find((row) => row.css === css && (list.limit === null || row.index < list.limit))

export const isInList = (source: PageText, place: ListPlace) => rowIn(source, place) !== undefined

const isCell = (source: PageText, listCss: string, cellCss: string) =>
  source.rows.some(
    ({ css, cell, many }) => css === listCss && (cell === cellCss || many === cellCss),
  )

export const cellAt = (source: PageText, place: ListPlace): number =>
  isInList(source, place)
    ? place.list.cells.findIndex((cell) => isCell(source, place.css, cell.css))
    : -1

export function listOptions(source: PageText, texts: PageText[]): ListOption[] {
  const options: ListOption[] = []
  for (const { css, cell } of source.rows) {
    const found = texts.flatMap(({ rows }) =>
      rows.filter((row) => row.css === css && row.cell === cell).map(({ index }) => index),
    )
    const count = new Set(found).size
    if (count > 1 && !options.some((option) => option.css === css || option.count === count))
      options.push({ css, cell, count })
  }
  return options.sort((a, b) => b.count - a.count).slice(0, maxOptions)
}

export function otherCell(
  { css, list }: ListPlace,
  at: number,
  texts: PageText[],
): string | undefined {
  const cell = list.cells[at]!
  const rows = texts.flatMap((text) => text.rows).filter((row) => row.css === css && row.many)
  return cell.many
    ? rows.find((row) => row.many === cell.css && row.cell !== cell.css)?.cell
    : rows.find((row) => row.cell === cell.css && row.many !== cell.css)?.many
}

export function listRows({ rows, ...place }: ListPick, texts: PageText[]): RowValue[][] | null {
  if (rows !== undefined) return rows
  const { cells } = place.list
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
  return [...found].sort(([a], [b]) => a - b).map(([, values]) => values)
}
