import { describe, expect, test } from "bun:test"
import { chordName } from "@arrange/keys"
import { expandPlan } from "@arrange/patterns/expand"
import {
  checkPlan,
  type Pattern,
  parsePlan,
  type Segment,
} from "@arrange/patterns/plan"
import { every, phraseOf, planOf } from "./helpers"

function expand(chords: [number, string][], segments: Segment[]) {
  const { phrase } = phraseOf(chords)
  return expandPlan(phrase, planOf(segments)).map(chordName).join(" ")
}

describe("expandPlan", () => {
  test.each<[Pattern, string]>([
    [{ pattern: "alternate", start: "D" }, "D J F K D J F K"],
    [{ pattern: "alternate", start: "J" }, "J F K D J F K D"],
    [
      { pattern: "alternate", start: "K", direction: "left" },
      "K F J D K F J D",
    ],
    [{ pattern: "trill", start: "F", partner: "J" }, "F J F J F J F J"],
    [{ pattern: "trill", start: "J", partner: "F" }, "J F J F J F J F"],
    [{ pattern: "stairs", start: "D", direction: "right" }, "D F J K D F J K"],
    [{ pattern: "stairs", start: "J", direction: "left" }, "J F D K J F D K"],
    [
      { pattern: "stairs", start: "D", direction: "right", turn: "fold" },
      "D F J K J F D F",
    ],
    [
      { pattern: "stairs", start: "J", direction: "left", turn: "fold" },
      "J F D F J K J F",
    ],
    [{ pattern: "jack", start: "K" }, "K K K K K K K K"],
    [{ pattern: "lanes", lanes: "D K F J  J F K D" }, "D K F J J F K D"],
    [{ pattern: "keep" }, "D D F F J J K K"],
  ])("%j を展開する", (pattern, expected) => {
    expect(
      expand(every(480, "DDFFJJKK"), [{ ...pattern, slots: [0, 7] }]),
    ).toBe(expected)
  })

  test("計画にない打鍵位置は元の配置のまま残す", () => {
    expect(
      expand(every(480, "DDDDD"), [
        { pattern: "trill", start: "J", partner: "K", slots: [1, 2] },
      ]),
    ).toBe("D J K D D")
  })

  test("同時押しの数を保ち、相手の鍵は反対の手から選ぶ", () => {
    expect(
      expand(
        [
          [0, "DF"],
          [480, "J"],
          [960, "DFJ"],
          [1440, "DFJK"],
        ],
        [{ pattern: "trill", start: "F", partner: "J", slots: [0, 3] }],
      ),
    ).toBe("FK J FJK DFJK")
  })

  test("同時押しの相手には、直前と直後に使う鍵を避ける", () => {
    expect(
      expand(
        [
          [0, "D"],
          [100, "F"],
          [200, "DF"],
          [300, "K"],
        ],
        [{ pattern: "alternate", start: "D", slots: [0, 3] }],
      ),
    ).toBe("D J DF K")
  })
})

describe("計画の検査", () => {
  const { phrase } = phraseOf(every(480, "DFJK"))
  const jack: Segment = { pattern: "jack", start: "F", slots: [0, 1] }

  test("知らない項目やパターンを、場所を添えて拒む", () => {
    const plan = planOf([jack])
    expect(parsePlan(plan)).toBe(plan)
    const withSegment = (segment: object) => () =>
      parsePlan({ ...plan, segments: [{ ...jack, ...segment }] })
    expect(withSegment({ pattern: "gallop" })).toThrow("segments[0].pattern")
    expect(withSegment({ partner: "J" })).toThrow("partner")
    expect(withSegment({ start: "S" })).toThrow("segments[0].start")
    expect(withSegment({ slots: [0] })).toThrow("segments[0].slots")
    expect(() => parsePlan({ ...plan, jackException: [] })).toThrow(
      "jackException",
    )
  })

  test.each<[string, Segment[], string]>([
    ["区間にない番号", [{ ...jack, slots: [2, 4] }], "#0〜#3"],
    ["逆順の範囲", [{ ...jack, slots: [2, 1] }], "小さい番号から"],
    ["重なる範囲", [jack, { ...jack, slots: [1, 2] }], "重ならない"],
    [
      "同じキーのトリル",
      [{ pattern: "trill", start: "F", partner: "F", slots: [0, 1] }],
      "異なる 2 つのキー",
    ],
    [
      "打鍵位置の数に合わない直接指定",
      [{ pattern: "lanes", lanes: "D F J", slots: [0, 1] }],
      "2 か所ですが、3 か所分",
    ],
    [
      "範囲外のキーの直接指定",
      [{ pattern: "lanes", lanes: "D L", slots: [0, 1] }],
      "#1 の「L」",
    ],
  ])("%sを拒む", (_, segments, message) => {
    expect(() => checkPlan(planOf(segments), phrase)).toThrow(message)
  })

  test("指定と違う小節の計画を拒む", () => {
    expect(() => checkPlan(planOf([], { bars: [2, 5] }), phrase)).toThrow(
      "区間が違います",
    )
  })
})
