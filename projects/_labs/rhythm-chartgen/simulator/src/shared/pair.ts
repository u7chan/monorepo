import type { SongSummary } from "./contract"
import type { Timeline } from "./timeline"

export type Pair = {
  left: SongSummary
  right: SongSummary
  bars: [number, number]
}

export function trialRange(
  timeline: Timeline,
  [first, last]: Pair["bars"],
  duration: number,
) {
  const bar = timeline.ticksPerBar
  if (
    timeline.toMs((last - 1) * bar) >= duration ||
    timeline.toMs(last * bar) <= 0
  )
    throw new Error("比較区間が音源の範囲外です")
  return {
    start: Math.max(0, timeline.toMs((first - 2) * bar)),
    end: Math.min(duration, timeline.toMs((last + 1) * bar)),
  }
}
