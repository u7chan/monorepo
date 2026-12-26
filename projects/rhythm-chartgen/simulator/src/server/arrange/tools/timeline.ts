import type { Chart } from "./contract"

export type Position = {
  /** 1 始まり。シミュレーターの「n 小節」と同じ数え方 */
  bar: number
  /** 1 始まり。8 分の裏は 1.5 のように小数になる */
  beat: number
  tick: number
  timeMs: number
}

export type Timeline = ReturnType<typeof createTimeline>

export function createTimeline({
  timing,
  audio,
}: Pick<Chart, "timing" | "audio">) {
  const { ppq, tempoMap, timeSignature } = timing
  const [beats, unit] = timeSignature
  const ticksPerBeat = (ppq * 4) / unit
  const ticksPerBar = ticksPerBeat * beats

  const segments: { tick: number; ms: number; ticksPerMinute: number }[] = []
  for (const { tick, bpm } of tempoMap) {
    const previous = segments.at(-1)
    segments.push({
      tick,
      ms: previous ? msFrom(previous, tick) : audio.offsetMs,
      ticksPerMinute: bpm * ppq,
    })
  }

  // 1 tick の長さを先に求めて掛けると、丸めの誤差で拍ちょうどの時刻がずれる
  function msFrom(segment: (typeof segments)[number], tick: number) {
    return (
      segment.ms + ((tick - segment.tick) * 60_000) / segment.ticksPerMinute
    )
  }

  const toMs = (tick: number) =>
    msFrom(
      segments.findLast((segment) => segment.tick <= tick) ?? segments[0]!,
      tick,
    )

  return {
    ticksPerBeat,
    ticksPerBar,
    toMs,
    locate(tick: number): Position {
      const beat = (tick % ticksPerBar) / ticksPerBeat + 1
      return {
        bar: Math.floor(tick / ticksPerBar) + 1,
        beat: Math.round(beat * 1_000) / 1_000,
        tick,
        timeMs: toMs(tick),
      }
    },
  }
}
