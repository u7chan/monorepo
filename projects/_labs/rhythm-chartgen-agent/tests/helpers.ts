import { type Key, laneOf } from "@arrange/keys"
import type { Plan, Segment } from "@arrange/patterns/plan"
import type { Chart, Master, Timing } from "@arrange/tools/contract"
import { extractPhrase } from "@arrange/tools/phrase"

export const BAR = 1_920

type Options = {
  tempoMap?: Timing["tempoMap"]
  timeSignature?: Timing["timeSignature"]
  offsetMs?: number
}

/** chords は [tick, 押すキー] の並び。BPM 125 なので 1 tick がちょうど 1 ms になる。 */
export function songOf(
  chords: [tick: number, keys: string][],
  {
    tempoMap = [{ tick: 0, bpm: 125 }],
    timeSignature = [4, 4],
    offsetMs = 0,
  }: Options = {},
): { master: Master; chart: Chart } {
  const source = {
    version: 1 as const,
    audio: { durationMs: 60_000, offsetMs },
    timing: { ppq: 480, tempoMap, timeSignature },
  }
  return {
    master: {
      ...source,
      events: chords.map(([tick], index) => ({
        id: idOf(index),
        tick,
        strength: 0.5,
        importance: 0.4,
        bands: { low: 0.1, mid: 0.2, high: 0.3 },
      })),
    },
    chart: {
      ...source,
      difficulty: "expert",
      laneCount: 4,
      notes: chords.flatMap(([tick, keys], index) =>
        [...keys]
          .map((key) => laneOf(key as Key))
          .toSorted((a, b) => a - b)
          .map((lane) => ({
            tick,
            lane,
            type: "tap" as const,
            sourceEventIds: [idOf(index)],
          })),
      ),
      generation: { settings: { jackGapMs: 160 } },
    },
  }
}

/** 1〜4 小節を区間にする。区間の前後の打鍵が要らないテスト用。 */
export function phraseOf(
  chords: [tick: number, keys: string][],
  options?: Options,
) {
  const song = songOf(chords, options)
  return { ...song, phrase: extractPhrase(song, [1, 4]) }
}

export function planOf(
  segments: Segment[],
  rest: Partial<Pick<Plan, "bars" | "jackExceptions">> = {},
): Plan {
  return { version: 1, bars: [1, 4], segments, ...rest }
}

/** from から step ごとに、keys の 1 文字ずつを単押しで並べる */
export const every = (step: number, keys: string, from = 0) =>
  [...keys].map((key, index): [number, string] => [from + index * step, key])

const idOf = (index: number) => `e${String(index + 1).padStart(4, "0")}`
