import { describe, expect, test } from "bun:test"
import type { JackException, Segment } from "@arrange/patterns/plan"
import type { Chart, Note } from "@arrange/tools/contract"
import { evaluatePlan } from "@arrange/tools/evaluate"
import { extractPhrase } from "@arrange/tools/phrase"
import { validate } from "@arrange/validator/validate"
import { BAR, every, phraseOf, planOf, songOf } from "./helpers"

/** 元譜面の notes を書き換えた候補を検査する */
function check(
  chords: [number, string][],
  edit: (notes: Note[]) => Note[],
  exceptions?: JackException[],
) {
  const { chart, phrase } = phraseOf(chords)
  const candidate = { ...chart, notes: edit(structuredClone(chart.notes)) }
  return validate({ original: chart, candidate, phrase, exceptions })
}

const codes = ({ violations }: ReturnType<typeof validate>) =>
  violations.map(({ code }) => code)

const quarters = every(480, "DFJK")

describe("変えてはいけないもの", () => {
  test("元譜面そのものは違反なしで、差分もない", () => {
    expect(check(quarters, (notes) => notes)).toMatchObject({
      ok: true,
      violations: [],
      existing: [],
      changedSlots: 0,
    })
  })

  test("レーンだけの変更を認め、変わった打鍵位置を数える", () => {
    const report = check(quarters, ([first, ...rest]) => [
      { ...first!, lane: 2 },
      ...rest,
    ])
    expect(report).toMatchObject({ ok: true, changedSlots: 1 })
  })

  test("打鍵の欠落・追加・移動を、位置を添えて拒む", () => {
    const missing = check(quarters, (notes) => notes.slice(1))
    expect(missing.violations).toMatchObject([
      {
        code: "note-count",
        at: { slot: 0, bar: 1, beat: 1, tick: 0, timeMs: 0 },
        message: expect.stringContaining("1 → 0"),
      },
    ])
    const added = check(quarters, ([first, ...rest]) => [
      first!,
      { ...first!, lane: 3 },
      ...rest,
    ])
    expect(codes(added)).toEqual(["note-count"])
    const moved = check(quarters, ([first, ...rest]) => [
      { ...first!, tick: 240 },
      ...rest,
    ])
    expect(moved.violations).toMatchObject([
      { code: "note-count", at: { tick: 0, slot: 0 } },
      { code: "note-count", at: { tick: 240, slot: null } },
    ])
  })

  test("元イベントへの参照の変化を拒む", () => {
    const report = check(quarters, ([first, ...rest]) => [
      { ...first!, sourceEventIds: ["e0002"] },
      ...rest,
    ])
    expect(codes(report)).toEqual(["source-events"])
  })

  test("改行を含む 1 つの ID と、複数の ID を区別する", () => {
    const { chart, phrase } = phraseOf(quarters)
    const withSources = (sourceEventIds: string[]): Chart => ({
      ...chart,
      notes: chart.notes.map((note) => ({ ...note, sourceEventIds })),
    })
    const report = validate({
      original: withSources(["a", "b"]),
      candidate: withSources(["a\nb"]),
      phrase,
    })
    expect(new Set(codes(report))).toEqual(new Set(["source-events"]))
  })

  test("範囲外のレーン、重複、並び順の乱れを拒む", () => {
    const chords: [number, string][] = [
      [0, "DF"],
      [480, "J"],
    ]
    const withLanes = (...lanes: number[]) =>
      check(chords, (notes) =>
        notes.map((note, index) => ({
          ...note,
          lane: lanes[index] ?? note.lane,
        })),
      )
    expect(withLanes(0, 4).violations).toMatchObject([
      { code: "lane-range", at: { slot: 0 } },
    ])
    expect(codes(withLanes(-1, 0))).toEqual(["lane-range"])
    expect(withLanes(1, 1).violations).toMatchObject([
      { code: "duplicate-lane", key: "F", at: { slot: 0 } },
    ])
    expect(codes(withLanes(1, 0))).toEqual(["note-order"])
  })

  test("区間外の打鍵と、notes 以外の項目の変更を拒む", () => {
    const song = songOf([...quarters, [BAR * 4, "D"]])
    const phrase = extractPhrase(song, [1, 4])
    const original = song.chart
    const candidate: Chart = structuredClone(original)
    candidate.notes.at(-1)!.lane = 3
    candidate.generation.settings.jackGapMs = 10
    const report = validate({ original, candidate, phrase })
    expect(report.violations).toMatchObject([
      { code: "metadata-changed", at: null },
      { code: "outside-changed", at: { slot: null, bar: 5, beat: 1 } },
    ])
  })
})

describe("同じ鍵の間隔", () => {
  test("間に別の鍵が入っても、下限を割れば実測値を添えて拒む", () => {
    const { chart, phrase } = phraseOf(every(75, "DFJ"))
    const { report } = evaluatePlan(
      chart,
      phrase,
      planOf([{ pattern: "trill", start: "F", partner: "J", slots: [0, 2] }]),
    )
    expect(report.violations).toEqual([
      expect.objectContaining({
        code: "same-key-gap",
        key: "F",
        gapMs: 150,
        limitMs: 160,
        from: expect.objectContaining({ slot: 0, timeMs: 0 }),
        at: expect.objectContaining({ slot: 2, timeMs: 150 }),
      }),
    ])
  })

  test("下限ちょうどの間隔は、端数のある開始時刻でも認める", () => {
    const { chart, phrase } = phraseOf(every(160, "DDDDDDDD"), {
      offsetMs: 0.1 + 0.2,
    })
    const report = validate({ original: chart, candidate: chart, phrase })
    expect(report.existing).toEqual([])
  })

  test("テンポが上がった先では、同じ tick の間隔でも拒む", () => {
    const { chart, phrase } = phraseOf(every(240, "DFJKDFJK"), {
      tempoMap: [
        { tick: 0, bpm: 125 },
        { tick: 960, bpm: 250 },
      ],
    })
    const { report } = evaluatePlan(
      chart,
      phrase,
      planOf([
        { pattern: "jack", start: "D", slots: [0, 1] },
        { pattern: "jack", start: "K", slots: [6, 7] },
      ]),
    )
    expect(report.violations).toMatchObject([
      { code: "same-key-gap", key: "K", gapMs: 120, at: { slot: 7 } },
    ])
  })

  test("区間の入口と出口の衝突を、向きを添えて拒む", () => {
    const song = songOf([
      [BAR - 100, "F"],
      [BAR, "D"],
      [BAR * 5 - 100, "K"],
      [BAR * 5, "J"],
    ])
    const phrase = extractPhrase(song, [2, 5])
    const { report } = evaluatePlan(
      song.chart,
      phrase,
      planOf([{ pattern: "lanes", lanes: "F J", slots: [0, 1] }], {
        bars: [2, 5],
      }),
    )
    expect(report.violations).toMatchObject([
      {
        boundary: "entry",
        key: "F",
        gapMs: 100,
        from: { slot: null },
        at: { slot: 0 },
      },
      {
        boundary: "exit",
        key: "J",
        gapMs: 100,
        from: { slot: 1 },
        at: { slot: null },
      },
    ])
  })

  test("元譜面の短い間隔は違反にせず、残ったか解消したかを分けて返す", () => {
    const chords: [number, string][] = [
      ...every(100, "DDFF"),
      [BAR * 4, "K"],
      [BAR * 4 + 50, "K"],
    ]
    const report = check(chords, (notes) =>
      notes.map((note) => (note.tick === 300 ? { ...note, lane: 3 } : note)),
    )
    expect(report).toMatchObject({
      ok: true,
      existing: [
        { key: "D", gapMs: 100, at: { slot: 1 }, resolved: false },
        { key: "F", gapMs: 100, at: { slot: 3 }, resolved: true },
      ],
      existingOutside: 1,
    })
  })

  test("元譜面と同じ位置でも、別の鍵に移した短い間隔は候補の違反にする", () => {
    const report = check(every(100, "DD"), (notes) =>
      notes.map((note) => ({ ...note, lane: 3 })),
    )
    expect(codes(report)).toEqual(["same-key-gap"])
    expect(report.existing).toMatchObject([{ key: "D", resolved: true }])
  })
})

describe("縦連の例外", () => {
  const jack = (slots: [number, number]): Segment => ({
    pattern: "jack",
    start: "F",
    slots,
  })
  const allow = (rest: Partial<JackException> = {}): JackException => ({
    key: "F",
    slots: [2, 4],
    minGapMs: 100,
    maxNotes: 3,
    ...rest,
  })
  function evaluate(
    segments: Segment[],
    jackExceptions: JackException[],
    keys = "DJDKJKJ",
  ) {
    const { chart, phrase } = phraseOf(every(100, keys))
    return evaluatePlan(chart, phrase, planOf(segments, { jackExceptions }))
      .report
  }

  test("明示した範囲・間隔・打数に収まる縦連を認める", () => {
    expect(evaluate([jack([2, 4])], [allow()])).toMatchObject({
      ok: true,
      violations: [],
    })
    expect(codes(evaluate([jack([2, 4])], []))).toEqual([
      "same-key-gap",
      "same-key-gap",
    ])
  })

  test("範囲の入口と出口は通常の下限で検査する", () => {
    expect(evaluate([jack([1, 5])], [allow()]).violations).toMatchObject([
      { code: "same-key-gap", limitMs: 160, at: { slot: 2 } },
      { code: "same-key-gap", limitMs: 160, at: { slot: 5 } },
    ])
  })

  test("例外で許した間隔や打数を超える縦連を拒む", () => {
    expect(
      evaluate([jack([2, 4])], [allow({ minGapMs: 120 })]).violations,
    ).toMatchObject([
      { code: "jack-gap", limitMs: 120, gapMs: 100, at: { slot: 3 } },
      { code: "jack-gap", limitMs: 120, gapMs: 100, at: { slot: 4 } },
    ])
    expect(
      evaluate([jack([2, 4])], [allow({ maxNotes: 2 })]).violations,
    ).toMatchObject([{ code: "jack-length", key: "F", at: { slot: 4 } }])
  })

  test("別の鍵の縦連と、別の打鍵を挟んだ再打鍵には使えない", () => {
    expect(codes(evaluate([jack([2, 3])], [allow({ key: "J" })]))).toEqual([
      "same-key-gap",
    ])
    const { chart, phrase } = phraseOf(every(75, "DFJKD"))
    const { report } = evaluatePlan(
      chart,
      phrase,
      planOf([{ pattern: "trill", start: "F", partner: "J", slots: [1, 3] }], {
        jackExceptions: [allow({ slots: [1, 3], minGapMs: 70 })],
      }),
    )
    expect(codes(report)).toEqual(["same-key-gap"])
  })

  test("重なる範囲や、通常の下限より緩くない間隔の指定を拒む", () => {
    expect(() => evaluate([], [allow(), allow({ slots: [4, 6] })])).toThrow(
      "重なっています",
    )
    expect(() => evaluate([], [allow({ minGapMs: 160 })])).toThrow(
      "160 ms より短く",
    )
    expect(() => evaluate([], [allow({ slots: [5, 9] })])).toThrow("#0〜#6")
  })
})

test("片手の連続と同じ鍵の反復を、区間の外に続く分も含めて測る", () => {
  const song = songOf([
    [BAR - 200, "D"],
    ...every(200, "DFDJKJJ", BAR),
    [BAR + 1_400, "DF"],
  ])
  const phrase = extractPhrase(song, [2, 5])
  const { load } = validate({
    original: song.chart,
    candidate: song.chart,
    phrase,
  })
  expect(load.original).toEqual(load.candidate)
  expect(load.candidate.hands.left).toMatchObject({
    notes: 5,
    chords: 1,
    longestRun: {
      hits: 4,
      from: { tick: BAR - 200 },
      durationMs: 600,
      shortestGapMs: 200,
    },
  })
  expect(load.candidate.hands.right).toMatchObject({
    notes: 4,
    chords: 0,
    longestRun: { hits: 4, durationMs: 600 },
  })
  expect(load.candidate.keys).toMatchObject({
    D: { notes: 3, longestRepeat: { hits: 2 }, shortestGapMs: 200 },
    J: { notes: 3, longestRepeat: { hits: 2, from: { tick: BAR + 1_000 } } },
    K: {
      notes: 1,
      longestRepeat: { hits: 1, shortestGapMs: null },
      shortestGapMs: null,
    },
  })
})
