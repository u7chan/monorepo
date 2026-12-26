import type { Timing } from "./contract"

export function sameTiming(a: Timing, b: Timing) {
  return (
    a.ppq === b.ppq &&
    a.timeSignature[0] === b.timeSignature[0] &&
    a.timeSignature[1] === b.timeSignature[1] &&
    a.tempoMap.length === b.tempoMap.length &&
    a.tempoMap.every(({ tick, bpm }, i) => {
      const other = b.tempoMap[i]!
      return tick === other.tick && bpm === other.bpm
    })
  )
}

type Segment = { tick: number; ms: number; ticksPerMinute: number }

export type Timeline = ReturnType<typeof createTimeline>

/** position の手前 beats 拍分の長さ（ms） */
export function waitBefore(
  { toMs, toTick, ticksPerBeat }: Timeline,
  position: number,
  beats: number,
) {
  // 時刻と tick の往復の丸めで、0 拍でも 0 にならないことがある
  if (beats === 0) return 0
  return position - toMs(toTick(position) - beats * ticksPerBeat)
}

export function createTimeline(timing: Timing, offsetMs: number) {
  // 1 tick の長さを先に求めて掛けると、丸めの誤差で拍ちょうどの時刻がずれる
  const toMs = (segment: Segment, tick: number) =>
    segment.ms + ((tick - segment.tick) * 60_000) / segment.ticksPerMinute

  const segments: Segment[] = []
  for (const { tick, bpm } of timing.tempoMap) {
    const previous = segments.at(-1)
    segments.push({
      tick,
      ms: previous ? toMs(previous, tick) : offsetMs,
      ticksPerMinute: bpm * timing.ppq,
    })
  }
  const [beats, unit] = timing.timeSignature
  const ticksPerBeat = (timing.ppq * 4) / unit

  const find = (value: number, key: "tick" | "ms") =>
    segments.findLast((segment) => segment[key] <= value) ?? segments[0]!

  return {
    ticksPerBeat,
    ticksPerBar: ticksPerBeat * beats,
    toMs: (tick: number) => toMs(find(tick, "tick"), tick),
    toTick(ms: number) {
      const segment = find(ms, "ms")
      return (
        segment.tick + ((ms - segment.ms) * segment.ticksPerMinute) / 60_000
      )
    },
  }
}
