import type { Box, PageGroup, PageText } from '../../shared/types'

export type Point = { x: number; y: number }

type Cells = Map<string, Set<number>>

function cellsByGroup(texts: PageText[]): Map<string, Cells> {
  const groups = new Map<string, Cells>()
  for (const { rows } of texts)
    for (const { css, cell, index } of rows) {
      const cells = groups.get(css) ?? new Map<string, Set<number>>()
      groups.set(css, cells.set(cell, (cells.get(cell) ?? new Set()).add(index)))
    }
  return groups
}

function sharedCells(cells: Cells): [string, number][] {
  const total = new Set([...cells.values()].flatMap((rows) => [...rows])).size
  return [...cells]
    .map(([cell, rows]): [string, number] => [cell, rows.size])
    .filter(([, count]) => count * 2 > total)
}

export function onlyCell(css: string, texts: PageText[]): string | undefined {
  // 画像を数えない: 飾りのアイコンが付くだけで、1 つしかない文字を自動で選べなくなる
  const written = texts.filter(({ image }) => !image)
  const singles = written.map((text) => ({
    ...text,
    rows: text.rows.filter(({ cell, many }) => cell !== many),
  }))
  const cells = sharedCells(cellsByGroup(singles).get(css) ?? new Map())
  return cells.length === 1 ? cells[0]![0] : undefined
}

const areaOf = ({ width, height }: Box) => width * height

export type RangeSpot = { group: PageGroup; row: Box & { index: number }; at: number }

export function suggestedSpots(groups: PageGroup[], texts: PageText[]): RangeSpot[] {
  // 並びごとに重ねない: 大きさのそろわない並びの大きな枠が、ほかの並びを隠してしまう
  return suggestedGroups(groups, texts)
    .flatMap((group) => group.rows.map((row, at) => ({ group, row, at })))
    .sort((a, b) => areaOf(b.row) - areaOf(a.row))
}

function suggestedGroups(groups: PageGroup[], texts: PageText[]): PageGroup[] {
  // 件数だけで決めない: 1 件の中のタグなど、小さな並びのほうが選ばれやすくなる
  const scores = new Map(
    [...cellsByGroup(texts)].map(([css, cells]) => [
      css,
      sharedCells(cells).reduce((sum, [, count]) => sum + count, 0),
    ]),
  )
  const known = new Map(groups.map((group) => [group.css, group]))
  const suggested = texts.flatMap(({ rows }) => {
    const found = rows.flatMap(({ css }) => known.get(css) ?? [])
    return found.toSorted((a, b) => scores.get(b.css)! - scores.get(a.css)!).slice(0, 1)
  })
  return [...new Set(suggested)]
}

const contains = ({ x, y, width, height }: Box, point: Point) =>
  point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height

export const centerOf = ({ x, y, width, height }: Box): Point => ({
  x: x + width / 2,
  y: y + height / 2,
})

export function groupsAt(groups: PageGroup[], point: Point, current: string): PageGroup[] {
  const found = groups
    .flatMap((group) => {
      const row = group.rows.find((box) => contains(box, point))
      return row ? [{ group, key: `${group.rows.length} ${areaOf(row)}`, area: areaOf(row) }] : []
    })
    .sort((a, b) => Number(b.group.css === current) - Number(a.group.css === current))
  // 同じ大きさの入れ子を残さない: 広げても、見た目が変わらない
  return [...new Map(found.toReversed().map((item) => [item.key, item])).values()]
    .sort((a, b) => a.area - b.area)
    .map(({ group }) => group)
}

const covers = (a: Box, b: Box) =>
  a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height

export function stacked(texts: PageText[]): PageText[] {
  // ページの順のまま重ねない: あとから重ねた背景の画像が、上の文字や小さな画像を隠してしまう
  // 画像をすべて奥に送らない: 同じ要素に文字があると、その文字の範囲に隠れて選べなくなる
  const backs = texts
    .filter(
      (source) => source.image && texts.some((other) => other !== source && covers(source, other)),
    )
    .sort((a, b) => areaOf(b) - areaOf(a))
  const behind = new Set(backs)
  return [...backs, ...texts.filter((source) => !behind.has(source))]
}
