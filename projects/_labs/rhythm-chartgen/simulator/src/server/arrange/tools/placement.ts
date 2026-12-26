import { type Chart, compareNotes, groupByTick, type Note } from "./contract"
import type { Phrase } from "./phrase"

/** 打鍵位置ごとのレーン。添字は Slot の index */
export type Placement = number[][]

export function applyPlacement(
  original: Chart,
  phrase: Phrase,
  placement: Placement,
): Chart {
  const lanesAt = new Map(
    phrase.slots.map(({ tick, index }) => [tick, placement[index]!]),
  )
  const notes = [...groupByTick(original.notes)].flatMap(([tick, before]) => {
    const lanes = lanesAt.get(tick)
    if (!lanes) return before
    return lanes
      .toSorted((a, b) => a - b)
      .map((lane, index): Note => ({ ...(before[index] ?? before[0]!), lane }))
  })
  return structuredClone({ ...original, notes: notes.toSorted(compareNotes) })
}
