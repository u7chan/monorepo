import type { Track } from "./session"

type Row = { time: number; left: number[]; right: number[] }

export function compareRows(
  left: Track,
  right: Track,
  from = 0,
  to = Infinity,
) {
  const rows = new Map<number, Row>()
  function add(track: Track, side: "left" | "right") {
    for (const [i, tick] of track.ticks.entries()) {
      if (tick < from || tick >= to) continue
      const time = track.times[i]!
      const row: Row = rows.get(tick) ?? { time, left: [], right: [] }
      if (row.time !== time) throw new Error("同じ tick の打鍵時刻が異なります")
      row[side].push(track.lanes[i]!)
      rows.set(tick, row)
    }
  }
  add(left, "left")
  add(right, "right")
  return Array.from(rows, ([tick, row]) => {
    const kind = !row.left.length
      ? "right"
      : !row.right.length
        ? "left"
        : row.left.length !== row.right.length
          ? "count"
          : row.left.some((lane) => !row.right.includes(lane))
            ? "placement"
            : null
    return { ...row, tick, kind, changed: kind !== null }
  }).sort((a, b) => a.tick - b.tick)
}

export function differences(left: Track, right: Track) {
  return compareRows(left, right)
    .filter((row) => row.changed)
    .map((row) => row.time)
}
