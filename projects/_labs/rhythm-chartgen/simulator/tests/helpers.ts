import type { Chart, Difficulty } from "../src/shared/contract"

type Options = {
  difficulty?: Difficulty
  tempoMap?: Chart["timing"]["tempoMap"]
  offsetMs?: number
}

/** notes は [tick, lane] の並び。BPM 120 なら 480 tick が 500ms になる。 */
export function chartOf(
  notes: [tick: number, lane: number][],
  {
    difficulty = "easy",
    tempoMap = [{ tick: 0, bpm: 120 }],
    offsetMs = 0,
  }: Options = {},
): Chart {
  return {
    version: 1,
    difficulty,
    laneCount: 4,
    audio: { durationMs: 10_000, offsetMs },
    timing: { ppq: 480, tempoMap, timeSignature: [4, 4] },
    notes: notes.map(([tick, lane]) => ({
      tick,
      lane,
      type: "tap",
      sourceEventIds: ["e0001"],
    })),
  }
}
