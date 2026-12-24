import type { Box, ShotMark } from '../../shared/types'

export type Size = { width: number; height: number }

export type KeyLabel = { text: string; mark: ShotMark }

const gap = 3
const coveredCost = 40
const maxStarts = 32

export const fullName = (key: string[]) => key.join('.')

export function labelsOf(marks: ShotMark[]): KeyLabel[] {
  const firsts = new Map<string, { key: string[]; mark: ShotMark }>()
  for (const mark of marks) {
    const id = JSON.stringify(mark.key)
    if (mark.key && !firsts.has(id)) firsts.set(id, { key: mark.key, mark })
  }
  const labels = [...firsts.values()]
  const shortName = (key: string[]) => key.at(-1)!
  return labels.map(({ key, mark }) => {
    const isShared = labels.some(
      (other) => other.key !== key && shortName(other.key) === shortName(key),
    )
    return { text: isShared ? fullName(key) : shortName(key), mark }
  })
}

function overlap(a: Box, b: Box) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return Math.max(0, width) * Math.max(0, height)
}

function isInside(inner: Box, outer: Box) {
  const isSmaller = inner.width * inner.height < outer.width * outer.height
  return isSmaller && overlap(inner, outer) >= inner.width * inner.height * 0.99
}

function distance(a: Box, b: Box) {
  const x = Math.max(b.x - a.x - a.width, a.x - b.x - b.width, 0)
  const y = Math.max(b.y - a.y - a.height, a.y - b.y - b.height, 0)
  return Math.hypot(x, y)
}

function nearest(starts: number[], length: number, max: number, from: number, to: number) {
  const inside = starts.map((start) => Math.min(Math.max(start, 0), Math.max(max - length, 0)))
  const away = (start: number) => Math.max(from - start - length, start - to, 0)
  return [...new Set(inside)].sort((a, b) => away(a) - away(b)).slice(0, maxStarts)
}

export function placeLabels(labels: { size: Size; mark: Box }[], marks: Box[], area: Size): Box[] {
  const placed: Box[] = []
  for (const { size, mark } of labels) {
    // 自分を囲む行の印は数えない: 行の中の空いた場所より、隣の項目の上が選ばれてしまう
    const others = marks.filter((other) => !isInside(mark, other))
    const around = [mark, ...placed]
    const lefts = nearest(
      around.flatMap(({ x, width }) => [
        x,
        x + width + gap,
        x - size.width - gap,
        x + width - size.width,
      ]),
      size.width,
      area.width,
      mark.x,
      mark.x + mark.width,
    )
    const tops = nearest(
      around.flatMap(({ y, height }) => [
        y - size.height - gap,
        y + height + gap,
        y,
        y + height - size.height,
      ]),
      size.height,
      area.height,
      mark.y,
      mark.y + mark.height,
    )
    const costOf = (box: Box) => {
      const hidden = placed.reduce((sum, other) => sum + overlap(box, other), 0)
      const share = others.reduce((sum, other) => {
        const smaller = Math.min(size.width * size.height, other.width * other.height)
        return sum + overlap(box, other) / smaller
      }, 0)
      return hidden * 1000 + share * coveredCost
    }
    const options = tops
      .flatMap((y) => lefts.map((x) => ({ x, y, ...size })))
      .map((box) => ({ box, away: distance(box, mark) }))
      .sort((a, b) => a.away - b.away)
    let best = { box: options[0]!.box, cost: Infinity }
    for (const { box, away } of options) {
      if (away >= best.cost) break
      const cost = away + costOf(box)
      if (cost < best.cost) best = { box, cost }
    }
    placed.push(best.box)
  }
  return placed
}
