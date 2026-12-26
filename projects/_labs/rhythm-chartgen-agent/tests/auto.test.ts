import { describe, expect, test } from "bun:test"
import { chordName } from "@arrange/keys"
import { planAutomatically } from "@arrange/patterns/auto"
import { evaluatePlan } from "@arrange/tools/evaluate"
import { extractPhrase } from "@arrange/tools/phrase"
import { BAR, every, phraseOf, songOf } from "./helpers"

const HALF = BAR / 2

function arrange(...args: Parameters<typeof phraseOf>) {
  const { chart, phrase } = phraseOf(...args)
  const plan = planAutomatically(chart, phrase)
  const { chart: candidate, report } = evaluatePlan(chart, phrase, plan)
  return { plan, report, keys: keysOf(candidate.notes) }
}

function keysOf(notes: { tick: number; lane: number }[]) {
  return [...Map.groupBy(notes, ({ tick }) => tick).values()]
    .map((chord) => chordName(chord.map(({ lane }) => lane)))
    .join(" ")
}

/** 続けて使った打鍵位置の数を、いちばん多い鍵について返す */
function longestRepeat(keys: string) {
  const chords = keys.split(" ")
  return Math.max(
    ...[..."DFJK"].map((key) =>
      Math.max(
        ...chords
          .map((chord) => (chord.includes(key) ? "x" : " "))
          .join("")
          .split(" ")
          .map((run) => run.length),
      ),
    ),
  )
}

describe("打鍵間隔によるパターンの選択", () => {
  test.each<[string, [number, string][], object]>([
    ["短い等間隔はトリル", every(120, "DDDDDD"), { pattern: "trill" }],
    ["長い等間隔は交互", every(120, "DDDDDDDD"), { pattern: "alternate" }],
    [
      "1 つおきに戻れない速さは階段",
      every(60, "DDDDD"),
      { pattern: "stairs", turn: "loop" },
    ],
    ["余裕のある 2〜3 打は縦連", every(240, "DFJ"), { pattern: "jack" }],
    [
      "繰り返さない不揃いなリズムは交互",
      [
        [0, "D"],
        [120, "D"],
        [600, "D"],
      ],
      { pattern: "alternate" },
    ],
  ])("%s", (_, chords, expected) => {
    const { plan, report } = arrange(chords)
    expect(plan.segments).toMatchObject([
      { ...expected, slots: [0, chords.length - 1] },
    ])
    expect(plan.segments[0]!.reason).toContain(`${chords.length} か所`)
    expect(report.ok).toBe(true)
  })

  test("不揃いなまとまりから、等間隔の連なりだけを切り出す", () => {
    const { plan } = arrange([[0, "D"], ...every(120, "FFFF", 480)])
    expect(plan.segments).toMatchObject([
      { slots: [0, 0] },
      { slots: [1, 4], pattern: "trill" },
    ])
  })
})

describe("反復", () => {
  const rhythm = (index: number) => every(120, "DDDD", HALF * index)

  test("同じリズムには同じ動きを使い、4 回ごとに左右を反転する", () => {
    const { plan } = arrange([0, 1, 2, 3, 4, 5].flatMap(rhythm))
    const moves = plan.segments.map(({ slots: _, reason, ...move }) => move)
    const [first] = moves
    expect(moves.slice(0, 4)).toEqual([first!, first!, first!, first!])
    expect(moves[4]).toEqual({ pattern: "trill", start: "J", partner: "F" })
    expect(moves[5]).toEqual(moves[4]!)
    expect(first).toEqual({ pattern: "trill", start: "F", partner: "J" })
  })

  test("縦連は、まとまりをまたいで続く等間隔の単押しでも 3 打までに抑える", () => {
    const { keys, plan, report } = arrange(every(480, "D".repeat(16)))
    expect(plan.segments).toContainEqual(
      expect.objectContaining({ pattern: "jack" }),
    )
    expect(longestRepeat(keys)).toBeLessThanOrEqual(3)
    expect(report.ok).toBe(true)
  })

  test("縦連は、区間の前後の打鍵とつなげても 3 打までに抑える", () => {
    for (const edge of "DFJK") {
      const song = songOf([
        ...every(480, edge.repeat(4)),
        ...every(480, "D".repeat(16), BAR),
        ...every(480, edge.repeat(4), BAR * 5),
      ])
      const phrase = extractPhrase(song, [2, 5])
      const { chart } = evaluatePlan(
        song.chart,
        phrase,
        planAutomatically(song.chart, phrase),
      )
      const keys = keysOf(chart.notes).split(" ")
      expect(longestRepeat(keys.slice(4, 20).join(" "))).toBeLessThanOrEqual(3)
      expect(keys[4]).not.toBe(edge)
      expect(keys[19]).not.toBe(edge)
    }
  })
})

describe("前後との接続", () => {
  test("区間の直前・直後の鍵と詰まらない開始鍵を選ぶ", () => {
    const run = every(100, "DDDD", BAR * 5 - 400)
    for (const [before, after] of ["FJ", "JF", "DK", "KD"]) {
      const song = songOf([
        [BAR - 100, before!],
        ...every(100, "DDDD", BAR),
        ...run,
        [BAR * 5, after!],
      ])
      const phrase = extractPhrase(song, [2, 5])
      const plan = planAutomatically(song.chart, phrase)
      expect(evaluatePlan(song.chart, phrase, plan).report.violations).toEqual(
        [],
      )
    }
  })

  test("元譜面の短い間隔しか成り立たない区間では、元の配置を残す", () => {
    const { plan, report, keys } = arrange(every(30, "DDDDDD"))
    expect(plan.segments).toMatchObject([{ pattern: "keep" }])
    expect(keys).toBe("D D D D D D")
    expect(report).toMatchObject({ ok: true, violations: [] })
    expect(report.existing).toHaveLength(5)
  })
})

test("どんなリズムでも、打鍵を変えずに違反のない同じ計画を返す", () => {
  let seed = 1
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647
    return seed % below
  }
  for (let round = 0; round < 60; round++) {
    const chords: [number, string][] = []
    const isSingle = round % 2 === 0
    for (
      let tick = 0;
      tick < BAR * 6;
      tick += [80, 120, 160, 240, 480][random(5)]!
    ) {
      const size = isSingle || random(4) > 0 ? 1 : 2 + random(2)
      const start = random(4)
      chords.push([
        tick,
        Array.from(
          { length: size },
          (_, step) => "DFJK"[(start + step) % 4],
        ).join(""),
      ])
    }
    const song = songOf(chords)
    const phrase = extractPhrase(song, [2, 5])
    const plan = planAutomatically(song.chart, phrase)
    expect(planAutomatically(song.chart, phrase)).toEqual(plan)

    const { chart, report } = evaluatePlan(song.chart, phrase, plan)
    expect(report.violations).toEqual([])
    if (!isSingle) continue
    const inside = chart.notes.filter(
      ({ tick }) => phrase.start.tick <= tick && tick < phrase.end.tick,
    )
    expect(longestRepeat(keysOf(inside))).toBeLessThanOrEqual(3)
  }
})
