import { compareRows } from "./differences"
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
  const counts: [number[], number[]] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]
  const slots = compareRows(left, right, from, to).map((row) => {
    const outside = row.tick < start || row.tick >= end
    if (!outside) {
      for (const lane of row.left) counts[0][lane]!++
      for (const lane of row.right) counts[1][lane]!++
    }
    return { ...row, at: fraction(row.tick), outside }
  })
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
