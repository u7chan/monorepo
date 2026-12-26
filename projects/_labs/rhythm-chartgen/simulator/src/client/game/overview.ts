import type { Timeline } from "../../shared/timeline"
import type { Pair } from "../../shared/pair"
import type { Track } from "./session"

export function overview(
  timeline: Timeline,
  bars: Pair["bars"],
  left: Track,
  right: Track,
  context: boolean,
  duration: number,
) {
  const bar = timeline.ticksPerBar
  const start = (bars[0] - 1) * bar
  const end = bars[1] * bar
  const from = context ? Math.max(0, start - bar) : start
  const to = context && timeline.toMs(end) < duration ? end + bar : end
  const fraction = (tick: number) => (tick - from) / (to - from)
  const rows = new Map<number, { left: number[]; right: number[] }>()
  const counts: [number[], number[]] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]
  for (let i = 0; i < left.ticks.length; i++) {
    const tick = left.ticks[i]!
    if (tick < from || tick >= to) continue
    const row = rows.get(tick) ?? { left: [], right: [] }
    row.left.push(left.lanes[i]!)
    row.right.push(right.lanes[i]!)
    rows.set(tick, row)
    if (tick >= start && tick < end) {
      counts[0][left.lanes[i]!]!++
      counts[1][right.lanes[i]!]!++
    }
  }
  const slots = Array.from(rows, ([tick, row]) => ({
    ...row,
    tick,
    at: fraction(tick),
    changed: row.left.some((lane) => !row.right.includes(lane)),
    outside: tick < start || tick >= end,
  }))
  const beats = Array.from(
    { length: Math.round((to - from) / timeline.ticksPerBeat) },
    (_, i) => {
      const tick = from + i * timeline.ticksPerBeat
      return {
        at: fraction(tick),
        number: tick % bar === 0 ? tick / bar + 1 : null,
        outside: tick < start || tick >= end,
      }
    },
  )
  return { slots, beats, counts, from, to, fraction }
}
