import { chordName, KEYS } from "../keys"
import type { Phrase } from "../tools/phrase"
import { expandPlan } from "./expand"
import type { Plan } from "./plan"

export function balanceOptions(phrase: Phrase, automatic: Plan) {
  const base = expandPlan(phrase, automatic)
  const halfBar =
    (phrase.end.tick - phrase.start.tick) /
    (2 * (phrase.bars[1] - phrase.bars[0] + 1))
  const groups = Map.groupBy(phrase.slots, (slot) =>
    Math.floor(slot.offsetTicks / halfBar),
  )
  const seen = new Map<
    string,
    { first: number; count: number; notes: number[][] }
  >()
  return [...groups].map(([half, slots]) => {
    const rhythm = slots.map((s) => [
      s.offsetTicks - half * halfBar,
      s.noteCount,
    ])
    const key = JSON.stringify(rhythm)
    const notes = slots.map((s) => base[s.index]!)
    const source = seen.get(key) ?? { first: half, count: 0, notes }
    seen.set(key, source)
    const occurrence = ++source.count
    const keep = notes.map(chordName).join(" ")
    const repeat = source.notes.map(chordName).join(" ")
    const mirror = source.notes
      .map((chord) => chordName(chord.map((n) => KEYS.length - 1 - n)))
      .join(" ")
    const options: Record<string, string> =
      occurrence === 1 ? { keep } : { keep, repeat, mirror }
    return {
      half,
      first: source.first,
      occurrence,
      rhythm,
      accents: slots.map((s) => Math.round(100 * s.importance)),
      options,
    }
  })
}

export type BalanceOptions = ReturnType<typeof balanceOptions>

export function arrange(groups: BalanceOptions, choices: unknown) {
  const repeats = groups.filter((g) => g.occurrence > 1)
  if (!Array.isArray(choices) || choices.length !== repeats.length) return null
  let i = 0
  const lanes = []
  for (const { occurrence, options } of groups) {
    const choice = occurrence === 1 ? "keep" : choices[i++]
    if (typeof choice !== "string" || !Object.hasOwn(options, choice))
      return null
    lanes.push(options[choice])
  }
  return lanes.join(" ")
}

export function alternatingPlan(phrase: Phrase, groups: BalanceOptions): Plan {
  const choices = groups
    .filter((g) => g.occurrence > 1)
    .map((g) => (g.occurrence % 2 === 0 ? "mirror" : "repeat"))
  return {
    version: 1,
    bars: phrase.bars,
    segments: [
      {
        pattern: "lanes",
        slots: [0, phrase.slots.length - 1],
        lanes: arrange(groups, choices)!,
      },
    ],
  }
}
