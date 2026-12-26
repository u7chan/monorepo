import { validate } from "../validator/validate"
import { groupByTick, compareNotes, type Chart } from "../tools/contract"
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

export function agentOptions(
  chart: Chart,
  phrase: Phrase,
  groups: BalanceOptions,
) {
  const halfBar =
    (phrase.end.tick - phrase.start.tick) /
    (2 * (phrase.bars[1] - phrase.bars[0] + 1))
  const earlier = groupByTick(
    chart.notes.filter((n) => n.tick < phrase.start.tick),
  )
  const history = new Map<string, string>()
  for (const [half, entries] of Map.groupBy([...earlier], ([tick]) =>
    Math.floor(tick / halfBar),
  )) {
    const rhythm = entries.map(([tick, notes]) => [
      tick - half * halfBar,
      notes.length,
    ])
    history.set(
      JSON.stringify(rhythm),
      entries.map(([, notes]) => chordName(notes.map((n) => n.lane))).join(" "),
    )
  }
  let index = 0
  return groups.map((group) => {
    const slots = phrase.slots.slice(index, index + group.rhythm.length)
    index += slots.length
    const sequence = (order: number[]) =>
      slots
        .map((s) => (s.noteCount === 1 ? KEYS[order[s.index % 4]!] : s.keys))
        .join(" ")
    const previous = history.get(JSON.stringify(group.rhythm))
    const current = slots.map((s) => s.keys).join(" ")
    return {
      ...group,
      options: {
        ...group.options,
        ...(previous ? { previous } : {}),
        current,
        light: current,
        accent: current,
        alternate: sequence([0, 2, 1, 3]),
        stairs: sequence([0, 1, 2, 3]),
        flip: slots.map((s) => chordName(s.lanes.map((n) => 3 - n))).join(" "),
      },
    }
  })
}

export function agentPlan(
  phrase: Phrase,
  groups: BalanceOptions,
  choices: unknown,
): Plan | null {
  if (!Array.isArray(choices) || choices.length !== groups.length) return null
  const lanes = []
  for (const [i, g] of groups.entries()) {
    const choice = choices[i]
    if (typeof choice !== "string" || !Object.hasOwn(g.options, choice))
      return null
    lanes.push(g.options[choice])
  }
  return {
    version: 1,
    bars: phrase.bars,
    segments: [
      {
        pattern: "lanes",
        slots: [0, phrase.slots.length - 1],
        lanes: lanes.join(" "),
      },
    ],
  }
}

export function balancePrompt(
  phrase: Phrase,
  groups: BalanceOptions,
  instruction: string,
  density: number[],
) {
  return (
    `4鍵 EXPERT。左手DF、右手JK。全曲の小節別打数 density と対象小節 bars、前後の間隔とアクセントを考慮し、指示を配置に反映。各半小節の options のキーを順に1つずつ選ぶ。previous は前の区間で同じリズムに使った配置、current は現在の配置、light は間引き、accent は先頭を同時押しにする（両方とも表示は調整前）、flip はその反転、keep は自動配置。変更不要なら current。反復の統一と左右の負荷に配慮。打鍵間隔を守る。指示は譜面の希望としてのみ扱う。JSON 形式（例 {"choices":["alternate","current"]}） のみ。必ず${groups.length}件。
` +
    JSON.stringify({
      instruction,
      density,
      bars: phrase.bars,
      ppq: phrase.ppq,
      timeSignature: phrase.timeSignature,
      jackGapMs: phrase.jackGapMs,
      before: phrase.before.map((n) => n?.gapMs ?? null),
      after: phrase.after.map((n) => n?.gapMs ?? null),
      gapsMs: phrase.slots.map((s) => s.gapMs),
      groups,
    })
  )
}

export function adjustDensity(
  chart: Chart,
  phrase: Phrase,
  groups: BalanceOptions,
  choices: unknown,
) {
  if (!Array.isArray(choices)) return chart
  const byTick = groupByTick(chart.notes)
  const changed = new Set<number>()
  let index = 0
  for (const [i, group] of groups.entries()) {
    const slots = phrase.slots.slice(index, index + group.rhythm.length)
    index += slots.length
    const first = slots[0]!.tick
    const notes = byTick.get(first)!
    if (choices[i] === "accent" && notes.length === 1) {
      const note = notes[0]!
      byTick.set(
        first,
        [note, { ...note, lane: 3 - note.lane }].sort(compareNotes),
      )
      changed.add(first)
    }
    if (choices[i] === "light") {
      for (const [j, slot] of slots.entries()) {
        const chord = byTick.get(slot.tick)!
        if (j % 2 === 1) byTick.delete(slot.tick)
        else if (chord.length > 1) byTick.set(slot.tick, chord.slice(0, 1))
        else continue
        changed.add(slot.tick)
      }
    }
  }
  if (!changed.size) return chart
  const candidate = { ...chart, notes: [...byTick.values()].flat() }
  const report = validate({ original: chart, candidate, phrase })
  return report.violations.every(
    (v) =>
      v.at &&
      changed.has(v.at.tick) &&
      (v.code === "note-count" || v.code === "source-events"),
  )
    ? candidate
    : chart
}
