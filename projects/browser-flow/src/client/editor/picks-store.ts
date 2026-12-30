import type { Box, PageGroup, PageText } from '../../shared/types'
import { centerOf, groupsAt, onlyCell, type Point } from './list-range'
import {
  cellAt,
  cellOf,
  isInList,
  isKept,
  otherCell,
  type ListPick,
  type PickedCell,
  type PickedList,
} from './picked-list'
import {
  type Pick,
  repicking,
  taking,
  picks,
  stopPicking,
  take,
  isListPick,
  shownShot,
  isPickable,
  shownTexts,
} from './steps-store'

function changePick(index: number, change: (pick: Pick) => Pick) {
  picks.value = picks.value.map((pick, at) => (at === index ? change(pick) : pick))
}

export function toggleRepicking(index: number) {
  repicking.value = repicking.value === index ? null : index
  taking.value = { kind: 'value' }
}

const shownGroups = () => (isPickable() ? (shownShot()?.groups ?? []) : [])

function movedCell(
  { name, many, required }: PickedCell,
  source: PageText,
  css: string,
): PickedCell[] {
  const all = many && source.rows.find((row) => row.css === css && row.many)?.many
  const kept = { name, ...(required && { required }) }
  if (all) return [{ ...kept, css: all, many }]
  const cell = cellOf(source, css)
  return cell ? [{ ...kept, ...cell }] : []
}

const addCells = (cells: PickedCell[], added: PickedCell[]) =>
  added.reduce(
    (all, cell) => (all.some(({ css }) => css === cell.css) ? all : [...all, cell]),
    cells,
  )

function cellsWithin(css: string, before: Pick | undefined, joined: Pick[]): PickedCell[] {
  const texts = shownTexts()
  const kept = before && isListPick(before) ? before : undefined
  const moved = (kept?.list.cells ?? []).flatMap((cell, at) => {
    const source = texts.find(
      (text) => cellAt(text, kept!, texts) === at && text.rows.some((row) => row.css === css),
    )
    return source ? movedCell(cell, source, css) : []
  })
  const added = joined.flatMap(({ name, css: place }) => {
    const source = texts.find((text) => text.css === place)
    return source ? movedCell({ name, css: '' }, source, css) : []
  })
  // 同じ範囲では作り直さない: 全部を取得する項目どうしは場所が同じで、1 つにまとまってしまう
  const cells =
    kept?.css === css ? addCells(kept.list.cells, added) : addCells([], [...moved, ...added])
  const only = cells.length ? undefined : onlyCell(css, texts)
  return only ? [{ name: '', css: only }] : cells
}

function setRange(index: number | null, css: string, at: Point) {
  const before = index === null ? undefined : picks.value[index]
  const texts = shownTexts()
  const joined = picks.value.filter(
    (pick) =>
      !pick.list &&
      texts.some((text) => text.css === pick.css && text.rows.some((row) => row.css === css)),
  )
  const cells = cellsWithin(css, before, joined)
  const isPlain = before?.list?.plain && cells.length <= 1
  const pick: Pick = {
    name: before?.name ?? '',
    css,
    list: {
      ...(before?.list?.skip && { skip: before.list.skip }),
      limit: before?.list?.limit ?? null,
      cells,
      ...(isPlain && { plain: true }),
    },
    at,
  }
  const changed = before
    ? picks.value.map((other) => (other === before ? pick : other))
    : [...picks.value, pick]
  picks.value = changed.filter((other) => !joined.includes(other))
  take({ kind: 'cells', pick: picks.value.indexOf(pick) })
}

export function chooseRange(css: string, at: Point) {
  if (taking.value.kind !== 'range') return
  const existing = picks.value.findIndex((pick) => pick.list && pick.css === css)
  setRange(taking.value.pick ?? (existing < 0 ? null : existing), css, at)
}

export function nextRange(index: number, step: 1 | -1): PageGroup | undefined {
  const pick = picks.value[index]!
  const groups = shownGroups()
  const row = groups.find(({ css }) => css === pick.css)?.rows[0]
  const point = pick.at ?? (row && centerOf(row))
  if (!point) return undefined
  const found = groupsAt(groups, point, pick.css)
  const at = found.findIndex(({ css }) => css === pick.css)
  return at < 0 ? undefined : found[at + step]
}

export function resizeRange(index: number, step: 1 | -1) {
  const group = nextRange(index, step)
  const { at } = picks.value[index]!
  const row = shownGroups().find(({ css }) => css === picks.value[index]!.css)?.rows[0]
  if (group && row) setRange(index, group.css, at ?? centerOf(row))
}

export function framedRows(): Box[] {
  if (taking.value.kind !== 'cells') return []
  const pick = picks.value[taking.value.pick]
  if (!pick?.list) return []
  const { list } = pick
  const rows = shownGroups().find(({ css }) => css === pick.css)?.rows ?? []
  const texts = shownTexts()
  return rows.filter(({ index }) => isKept({ css: pick.css, list }, index, texts))
}

export function toggleFolded(index: number) {
  changePick(index, (pick) => ({ ...pick, folded: !pick.folded }))
}

function changeList(index: number, change: (list: PickedList) => PickedList) {
  changePick(index, (pick) =>
    pick.list ? { ...pick, list: change(pick.list), rows: undefined } : pick,
  )
}

const countOf = (value: string): number | null => {
  const count = Number(value)
  return Number.isSafeInteger(count) && count > 0 ? count : null
}

export function limitList(index: number, value: string) {
  changeList(index, (list) => ({ ...list, limit: countOf(value) }))
}

export function skipRows(index: number, value: string) {
  const skip = countOf(value)
  changeList(index, ({ skip: _, ...list }) => ({ ...(skip !== null && { skip }), ...list }))
}

export function requireCell(index: number, cellIndex: number | null) {
  changeList(index, (list) => ({
    ...list,
    cells: list.cells.map(({ required: _, ...cell }, at) =>
      at === cellIndex ? { ...cell, required: true } : cell,
    ),
  }))
}

function moved<T>(items: T[], from: number, to: number): T[] {
  return items.toSpliced(from, 1).toSpliced(to, 0, items[from]!)
}

export function moveCell(index: number, from: number, to: number) {
  // changeList を使わない: 順番だけの変更で、確かめた値を捨ててしまう
  changePick(index, (pick) =>
    pick.list
      ? {
          ...pick,
          list: { ...pick.list, cells: moved(pick.list.cells, from, to) },
          ...(pick.rows && { rows: pick.rows.map((row) => moved(row, from, to)) }),
        }
      : pick,
  )
}

export function movePick(from: number, to: number) {
  const places = moved([...picks.value.keys()], from, to)
  picks.value = moved(picks.value, from, to)
  if (repicking.value !== null) repicking.value = places.indexOf(repicking.value)
  const current = taking.value
  if (current.kind !== 'value' && current.pick !== null)
    taking.value = { ...current, pick: places.indexOf(current.pick) }
}

export function renameCell(index: number, cellIndex: number, name: string) {
  // changeList を使わない: 名前だけの変更で、確かめた値を捨ててしまう
  changePick(index, (pick) =>
    pick.list
      ? {
          ...pick,
          list: {
            ...pick.list,
            cells: pick.list.cells.map((cell, position) =>
              position === cellIndex ? { ...cell, name } : cell,
            ),
          },
        }
      : pick,
  )
}

export function removeCell(index: number, cellIndex: number) {
  changeList(index, (list) => ({ ...list, cells: list.cells.toSpliced(cellIndex, 1) }))
}

export function setPlain(index: number, plain: boolean) {
  // changeList を使わない: 形だけの変更で、確かめた値を捨ててしまう
  changePick(index, (pick) => {
    if (!pick.list || (plain && pick.list.cells.length > 1)) return pick
    const { plain: _, ...list } = pick.list
    return { ...pick, list: { ...list, ...(plain && { plain }) } }
  })
}

export function toggleMany(index: number, cellIndex: number) {
  const pick = picks.value[index]!
  const css = isListPick(pick) ? otherCell(pick, cellIndex, shownTexts()) : undefined
  if (css === undefined) return
  changeList(index, (list) => {
    const { many, single: _, ...kept } = list.cells[cellIndex]!
    const cell: PickedCell = many
      ? { ...kept, css }
      : { ...kept, css, many: true, single: kept.css }
    return { ...list, cells: list.cells.with(cellIndex, cell) }
  })
}

function pickInList(index: number, pick: Pick & ListPick, source: PageText) {
  if (!isInList(source, pick, shownTexts())) return
  const at = cellAt(source, pick, shownTexts())
  const cell = cellOf(source, pick.css)!
  if (at >= 0) {
    removeCell(index, at)
    return
  }
  changeList(index, ({ cells, plain, ...list }) => ({
    ...list,
    cells: [...cells, { name: '', ...cell }],
    ...(plain && !cells.length && { plain }),
  }))
  if (pick.folded) toggleFolded(index)
}

export function pickText(source: PageText) {
  const { css, text } = source
  if (taking.value.kind === 'cells') {
    const list = picks.value[taking.value.pick]
    if (list && isListPick(list)) pickInList(taking.value.pick, list, source)
    return
  }
  const index = repicking.value
  if (index !== null) {
    changePick(index, (pick) => ({ ...pick, css, text }))
    repicking.value = null
    return
  }
  const alone = picks.value.findIndex((pick) => !pick.list && pick.css === css)
  if (alone >= 0) removePick(alone)
  else picks.value = [...picks.value, { name: '', css, text }]
}

export function removePick(index: number) {
  stopPicking()
  picks.value = picks.value.toSpliced(index, 1)
  const current = taking.value
  if (current.kind === 'value' || current.pick === null || current.pick < index) return
  taking.value =
    current.pick === index ? { kind: 'range', pick: null } : { ...current, pick: current.pick - 1 }
}

export function renamePick(index: number, name: string) {
  changePick(index, (pick) => ({ ...pick, name }))
}
