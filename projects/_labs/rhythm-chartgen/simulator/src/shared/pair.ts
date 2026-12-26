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

export function lastPlayableBar(
  timeline: Timeline,
  chartMs: number,
  decodedMs: number,
) {
  const limit = Math.min(chartMs, decodedMs)
  const { ticksPerBar, toMs, toTick } = timeline
  const bar = Math.max(1, Math.floor(toTick(limit) / ticksPerBar) + 1)
  // tick への変換誤差で曲末ちょうどの小節を含めないようにする。
  return bar > 1 && toMs((bar - 1) * ticksPerBar) >= limit ? bar - 1 : bar
}
