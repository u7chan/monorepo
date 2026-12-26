import { isDeepStrictEqual } from "node:util"
import { chordName, handOf, KEYS, laneOf, type Key } from "./keys"
import { InputError } from "./shape"
import {
  groupByTick,
  type Note,
  type Chart,
  type Master,
} from "./tools/contract"
import type { Phrase } from "./tools/phrase"
import type { Candidate } from "./tools/song"
import { createTimeline } from "./tools/timeline"
import { validate } from "./validator/validate"

function fingerings(keys: unknown) {
  if (
    keys !== undefined &&
    (typeof keys !== "string" || !/^(DF|DJ|DK|FJ|FK|JK)(\+[DFJK])?$/.test(keys))
  )
    throw new InputError(
      "--keys は DF / DJ / DK / FJ / FK / JK のいずれかです（片手なら JK+D なども可）",
    )
  const [pair, beat] = keys?.split("+") ?? []
  const accent = beat ? laneOf(beat as Key) : undefined
  const choices = []
  for (const a of KEYS.keys()) {
    for (const b of KEYS.keys()) {
      if (a === b || (pair && chordName([a, b]) !== pair)) continue
      if (
        accent !== undefined &&
        (handOf(accent) === handOf(a) || handOf(accent) === handOf(b))
      )
        throw new InputError("拍を添える鍵はトリルと逆の手から選んでください")
      choices.push({ a, b, accent, oneHand: handOf(a) === handOf(b) })
    }
  }
  return choices.sort((x, y) => Number(x.oneHand) - Number(y.oneHand))
}

export function rollCandidate(
  { chart: original, master }: { chart: Chart; master: Master },
  phrase: Phrase,
  start: unknown,
  keys?: unknown,
): Candidate {
  if (typeof start !== "string" || !/^[1-9]\d*:[1-9]\d*$/.test(start))
    throw new InputError("--roll は開始小節:拍で指定してください（例: 8:3）")
  const [bar = 0, beat = 0] = start.split(":").map(Number)
  const timeline = createTimeline(original)
  const first =
    (bar - 1) * timeline.ticksPerBar + (beat - 1) * timeline.ticksPerBeat
  const step = phrase.ppq / 4
  const end = first + 8 * step
  if (
    phrase.timeSignature[1] !== 4 ||
    !Number.isInteger(step) ||
    beat > phrase.timeSignature[0] ||
    first < phrase.start.tick ||
    end > phrase.end.tick
  )
    throw new InputError("4分音符を1拍とする区間内に16分8打を指定してください")
  const inside = ({ tick }: { tick: number }) => first <= tick && tick < end
  const events = master.events
    .filter(inside)
    .toSorted((a, b) => a.tick - b.tick)
  const before = groupByTick(original.notes.filter(inside))
  const spacing = timeline.toMs(first + step) - timeline.toMs(first)
  if (
    events.length !== 8 ||
    events.some(
      ({ tick, strength }, i) =>
        tick !== first + i * step ||
        strength <= 0 ||
        timeline.toMs(tick) < 0 ||
        timeline.toMs(tick) >= original.audio.durationMs ||
        Math.abs(timeline.toMs(tick) - timeline.toMs(first) - spacing * i) >
          0.001,
    ) ||
    !before.size ||
    [...before.keys()].some((tick) => (tick - first) % step !== 0)
  )
    throw new InputError(
      "指定位置に等間隔の発音候補8打と対応する元譜面が必要です",
    )

  const earlier = original.notes.filter((n) => n.tick < first)
  const later = original.notes.filter((n) => n.tick >= end)
  for (const { a, b, accent } of fingerings(keys)) {
    const groups = events.map(({ tick, id }, i) => {
      const lanes = [i % 2 === 0 ? a : b]
      if (accent !== undefined && i % 4 === 0) lanes.push(accent)
      return lanes
        .sort((x, y) => x - y)
        .map((lane): Note => ({
          tick,
          lane,
          type: "tap",
          sourceEventIds: [id],
        }))
    })
    const roll = groups.flat()
    const chart = { ...original, notes: [...earlier, ...roll, ...later] }
    const report = validate({ original, candidate: chart, phrase })
    // A〜E の検査は変えず、選び直した8位置に限って打数と参照の差を許す。
    const ticks = new Set(roll.map((n) => n.tick))
    if (
      report.violations.some(
        (v) =>
          !v.at ||
          !ticks.has(v.at.tick) ||
          (v.code !== "note-count" && v.code !== "source-events"),
      ) ||
      report.existing.some(
        (v) => !v.resolved && (ticks.has(v.from.tick) || ticks.has(v.at.tick)),
      )
    )
      continue
    const changes = groups.map((after) => {
      const note = after[0]!
      const old = before.get(note.tick) ?? []
      return {
        ...timeline.locate(note.tick),
        before: old,
        after,
        reason:
          after.length > 1
            ? "opposite-beat"
            : old.length === 0
              ? "restore-onset"
              : old.length > 1
                ? "reduce-chord"
                : "alternate",
      }
    })
    const changedSlots = changes.filter(
      (c) => !isDeepStrictEqual(c.before, c.after),
    ).length
    return {
      method: "F",
      plan: null,
      chart,
      conditions: { start, ...(keys !== undefined && { keys }), changes },
      report: { ...report, ok: true, violations: [], changedSlots },
    }
  }
  throw new InputError("前後を含めて同鍵間隔を守れる固定2鍵がありません")
}
