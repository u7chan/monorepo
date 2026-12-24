import type { PageList, PageRow, PageText } from '../../shared/types'

type ListPlace = { css: string; list: PageList }

export type ListPick = ListPlace & { rows?: (string | null)[][] | null }

export const isInList = (source: PageText, css: string) =>
  source.rows.some((row) => row.css === css)

const isWithin = ({ index }: PageRow, limit: number | null) => limit === null || index < limit

export const isTakenBy = (source: PageText, { css, list }: ListPlace) =>
  source.rows.some(
    (row) =>
      row.css === css &&
      isWithin(row, list.limit) &&
      list.cells.some((cell) => cell.css === row.cell),
  )

const sharedRow = (first: PageText, second: PageText): [PageRow, PageRow] | undefined => {
  const pairs = first.rows.flatMap((row): [PageRow, PageRow][] =>
    second.rows
      .filter((other) => other.css === row.css && other.index !== row.index)
      .map((other) => [row, other]),
  )
  return pairs.find(([row, other]) => row.cell === other.cell) ?? pairs[0]
}

export const canPair = (first: PageText, second: PageText) => sharedRow(first, second) !== undefined

export function inferList(
  first: PageText,
  second: PageText,
  texts: PageText[],
): { css: string; cell: string } | null {
  const shared = sharedRow(first, second)
  if (!shared) return null
  const [{ css, cell }, other] = shared
  const count = (cell: string) =>
    texts.filter((text) => text.rows.some((row) => row.css === css && row.cell === cell)).length
  return { css, cell: count(other.cell) > count(cell) ? other.cell : cell }
}

export function listRows(
  { css, list, rows }: ListPick,
  texts: PageText[],
): (string | null)[][] | null {
  if (rows !== undefined) return rows
  const found = new Map<number, (string | null)[]>()
  for (const { text, rows } of texts)
    for (const row of rows) {
      if (row.css !== css || !isWithin(row, list.limit)) continue
      const values = found.get(row.index) ?? list.cells.map(() => null)
      list.cells.forEach((cell, at) => {
        if (cell.css === row.cell) values[at] = text
      })
      found.set(row.index, values)
    }
  return [...found].sort(([a], [b]) => a - b).map(([, values]) => values)
}
