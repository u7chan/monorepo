import { isDeepStrictEqual } from "node:util"
import { chordName, keyOf, laneOf } from "../keys"
import { checkExceptions, type JackException } from "../patterns/plan"
import {
  type Chart,
  compareNotes,
  groupByTick,
  type Note,
} from "../tools/contract"
import type { Phrase } from "../tools/phrase"
import { createTimeline, type Position } from "../tools/timeline"
import { isShort, type KeyPair, pairId, sameKeyPairs } from "./gaps"
import { type Load, measureLoad } from "./load"

export type ViolationCode =
  | "metadata-changed"
  | "note-order"
  | "outside-changed"
  | "note-count"
  | "source-events"
  | "lane-range"
  | "duplicate-lane"
  | "same-key-gap"
  | "jack-gap"
  | "jack-length"

/** slot は区間内の打鍵位置の番号。区間外なら null */
export type Place = Position & { slot: number | null }

export type Violation = {
  code: ViolationCode
  message: string
  at: Place | null
  key?: string
  /** 間隔の違反で、先に打つ側 */
  from?: Place
  gapMs?: number
  limitMs?: number
  /** 区間の外の打鍵と衝突したときの向き */
  boundary?: "entry" | "exit"
}

export type ExistingIssue = {
  key: string
  from: Place
  at: Place
  gapMs: number
  limitMs: number
  resolved: boolean
}

export type Report = {
  ok: boolean
  /** 候補が生んだ違反。1 つでもあれば採用しない */
  violations: Violation[]
  /** 元譜面にもともとあった、区間に関わる短い同鍵間隔 */
  existing: ExistingIssue[]
  /** 元譜面にもともとある、区間外だけの短い同鍵間隔の数 */
  existingOutside: number
  changedSlots: number
  load: { original: Load; candidate: Load }
}

export function validate({
  original,
  candidate,
  phrase,
  exceptions = [],
}: {
  original: Chart
  candidate: Chart
  phrase: Phrase
  exceptions?: readonly JackException[]
}): Report {
  checkExceptions(exceptions, phrase)
  const timeline = createTimeline(original)
  const slotAt = new Map(phrase.slots.map(({ tick, index }) => [tick, index]))
  const isInside = (tick: number) =>
    phrase.start.tick <= tick && tick < phrase.end.tick
  const place = (tick: number): Place => ({
    ...timeline.locate(tick),
    slot: slotAt.get(tick) ?? null,
  })

  const before = groupByTick(original.notes)
  const after = groupByTick(candidate.notes)
  const ticks = [...new Set([...before.keys(), ...after.keys()])].toSorted(
    (a, b) => a - b,
  )

  const shortPairs = (chart: Chart) =>
    sameKeyPairs(chart.notes, timeline.toMs).filter(({ gapMs }) =>
      isShort(gapMs, phrase.jackGapMs),
    )
  const originalShort = shortPairs(original)
  const candidateShort = shortPairs(candidate)
  const originalIds = new Set(originalShort.map(pairId))
  const candidateIds = new Set(candidateShort.map(pairId))
  const touchesPhrase = ({ fromTick, toTick }: KeyPair) =>
    isInside(fromTick) || isInside(toTick)

  const violations = [
    ...checkMetadata(),
    ...ticks.flatMap((tick) =>
      isInside(tick) ? checkInside(tick) : checkOutside(tick),
    ),
    ...candidateShort
      .filter((pair) => !originalIds.has(pairId(pair)))
      .flatMap(checkGap),
    ...exceptions.flatMap(checkLength),
  ]
  return {
    ok: violations.length === 0,
    violations,
    existing: originalShort.filter(touchesPhrase).map((pair) => ({
      key: keyOf(pair.lane),
      from: place(pair.fromTick),
      at: place(pair.toTick),
      gapMs: pair.gapMs,
      limitMs: phrase.jackGapMs,
      resolved: !candidateIds.has(pairId(pair)),
    })),
    existingOutside: originalShort.filter((pair) => !touchesPhrase(pair))
      .length,
    changedSlots: phrase.slots.filter(
      ({ tick, keys }) => lanesOf(after.get(tick)) !== keys,
    ).length,
    load: {
      original: measureLoad(original, phrase),
      candidate: measureLoad(candidate, phrase),
    },
  }

  function checkMetadata(): Violation[] {
    const { notes: _before, ...expected } = original
    const { notes, ...actual } = candidate
    const names = new Set([...Object.keys(expected), ...Object.keys(actual)])
    const changed = [...names].filter(
      (name) =>
        !isDeepStrictEqual(
          expected[name as keyof typeof expected],
          actual[name as keyof typeof actual],
        ),
    )
    const found: Violation[] = changed.map((name) => ({
      code: "metadata-changed",
      message: `notes 以外の項目 ${name} が元譜面と違います`,
      at: null,
    }))
    const unordered = notes.find(
      (note, index) => index > 0 && compareNotes(notes[index - 1]!, note) > 0,
    )
    if (unordered) {
      found.push({
        code: "note-order",
        message: "notes が tick・lane の昇順に並んでいません",
        at: place(unordered.tick),
      })
    }
    return found
  }

  function checkOutside(tick: number): Violation[] {
    const [expected, actual] = [before.get(tick), after.get(tick)]
    if (isDeepStrictEqual(sorted(expected), sorted(actual))) return []
    return [
      {
        code: "outside-changed",
        message: `区間外の打鍵が変わっています（${lanesOf(expected) || "なし"} → ${lanesOf(actual) || "なし"}）`,
        at: place(tick),
      },
    ]
  }

  function checkInside(tick: number): Violation[] {
    const [expected, actual] = [before.get(tick) ?? [], after.get(tick) ?? []]
    const at = place(tick)
    const found: Violation[] = []
    if (expected.length !== actual.length) {
      found.push({
        code: "note-count",
        message: `打鍵数が変わっています（${expected.length} → ${actual.length}）`,
        at,
      })
    } else if (!isDeepStrictEqual(sourcesOf(expected), sourcesOf(actual))) {
      found.push({
        code: "source-events",
        message: "元イベントへの参照が変わっています",
        at,
      })
    }
    const lanes = actual.map(({ lane }) => lane)
    for (const lane of new Set(lanes)) {
      if (lane < 0 || lane >= original.laneCount) {
        found.push({
          code: "lane-range",
          message: `レーン ${lane} は範囲外です（0〜${original.laneCount - 1}）`,
          at,
          key: keyOf(lane),
        })
      }
      if (lanes.filter((other) => other === lane).length > 1) {
        found.push({
          code: "duplicate-lane",
          message: `${keyOf(lane)} が同じ位置で重複しています`,
          at,
          key: keyOf(lane),
        })
      }
    }
    return found
  }

  function checkGap(pair: KeyPair): Violation[] {
    const exception = exceptions.find((entry) => covers(entry, pair))
    if (exception && !isShort(pair.gapMs, exception.minGapMs)) return []
    const limitMs = exception?.minGapMs ?? phrase.jackGapMs
    const boundary =
      isInside(pair.fromTick) === isInside(pair.toTick)
        ? undefined
        : isInside(pair.toTick)
          ? ("entry" as const)
          : ("exit" as const)
    const where = {
      entry: "区間の直前の打鍵と近すぎます",
      exit: "区間の直後の打鍵と近すぎます",
      inside: "同じ鍵の間隔が短すぎます",
    }[boundary ?? "inside"]
    return [
      {
        code: exception ? "jack-gap" : "same-key-gap",
        message: `${keyOf(pair.lane)}: ${exception ? "縦連の例外で許した間隔より短いです" : where}`,
        at: place(pair.toTick),
        key: keyOf(pair.lane),
        from: place(pair.fromTick),
        gapMs: pair.gapMs,
        limitMs,
        ...(boundary && { boundary }),
      },
    ]
  }

  function checkLength(exception: JackException): Violation[] {
    const found: Violation[] = []
    let hits = 1
    let end: number | undefined
    for (const pair of candidateShort) {
      if (!covers(exception, pair)) continue
      hits = pair.fromTick === end ? hits + 1 : 2
      end = pair.toTick
      if (hits !== exception.maxNotes + 1) continue
      found.push({
        code: "jack-length",
        message: `${exception.key}: 縦連が例外で許した ${exception.maxNotes} 打を超えています`,
        at: place(pair.toTick),
        key: exception.key,
      })
    }
    return found
  }

  function covers({ key, slots: [first, last] }: JackException, pair: KeyPair) {
    const from = slotAt.get(pair.fromTick)
    const to = slotAt.get(pair.toTick)
    if (from === undefined || to === undefined) return false
    // 別の打鍵を挟んだ再打鍵は縦連ではないので、例外の対象にしない
    return (
      pair.lane === laneOf(key) &&
      to === from + 1 &&
      first <= from &&
      to <= last
    )
  }
}

const sorted = (notes: Note[] = []) => notes.toSorted(compareNotes)

const lanesOf = (notes: Note[] = []) => chordName(notes.map(({ lane }) => lane))

const sourcesOf = (notes: Note[]) =>
  notes.map(({ sourceEventIds }) => JSON.stringify(sourceEventIds)).toSorted()
