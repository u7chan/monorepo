import { expect, test } from "bun:test"
import { runModel, type Driver } from "../src/model/run"
import {
  alternatingPlan,
  arrange,
  balanceOptions,
} from "@arrange/patterns/balance"
import { evaluatePlan } from "@arrange/tools/evaluate"
import { BAR, phraseOf, planOf } from "./helpers"

const example = phraseOf([
  [0, "DF"],
  [240, "F"],
  [BAR / 2, "DJ"],
  [BAR / 2 + 240, "K"],
  [BAR, "DK"],
  [BAR + 240, "D"],
  [BAR * 2, "F"],
  [BAR * 2 + 240, "K"],
])
const groups = balanceOptions(example.phrase, planOf([]))

test("半小節内の位置と同時押し数が一致した反復だけを初出から左右反転する", () => {
  expect(groups.map((g) => g.occurrence)).toEqual([1, 2, 3, 1])
  expect(arrange(groups, ["mirror", "repeat"])).toBe("DF F JK J DF F F K")
  expect(arrange(groups, ["keep", "keep"])).toBe("DF F DJ K DK D F K")
  const { chart, phrase } = example
  const rule = evaluatePlan(chart, phrase, alternatingPlan(phrase, groups))
  expect(rule.report.ok).toBe(true)
  expect(rule.chart.notes.map((n) => n.sourceEventIds)).toEqual(
    chart.notes.map((n) => n.sourceEventIds),
  )
})

function select(choices: unknown, { chart, phrase } = example) {
  const driver: Driver = async (_, prompt, __, begin, usage) => {
    begin()
    if (prompt.includes("e0001") || prompt.includes(process.cwd()))
      throw new Error()
    usage(100, 10)
    return JSON.stringify({
      intent: "反復の確認",
      choices,
      lanes: { "0": "K" },
    })
  }
  return runModel(
    "G",
    chart,
    phrase,
    driver,
    new AbortController().signal,
    "none",
    balanceOptions(phrase, planOf([])),
  )
}

test("Gは候補名だけを1回で選び、欠落・過剰・未知の指示を棄却する", async () => {
  const result = await select(["repeat", "mirror"])
  expect(result.record).toMatchObject({
    calls: 1,
    choices: ["repeat", "mirror"],
    status: "accepted",
  })
  expect(result.candidate?.plan?.segments[0]).toMatchObject({
    lanes: "DF F DF F JK J F K",
  })
  for (const choices of [
    null,
    ["keep"],
    ["mirror", "repeat", "keep"],
    ["constructor", "keep"],
    ["D", "J"],
  ]) {
    const invalid = await select(choices)
    expect(invalid.record.status).toBe("invalid")
    expect(invalid.candidate).toBeUndefined()
  }
})

test("反転で次の小節と衝突した候補は書き出さない", async () => {
  const song = phraseOf([
    [BAR * 3 + 840, "D"],
    [BAR * 3 + 1800, "F"],
    [BAR * 4, "K"],
  ])
  const result = await select(["mirror"], song)
  expect(result.record.status).toBe("invalid")
  expect(result.record.attempts[0]?.violations[0]).toMatchObject({
    code: "same-key-gap",
    boundary: "exit",
  })
  expect(result.candidate).toBeUndefined()
})

test("反復がない場合や反転しても同じ場合はモデルを呼ばない", async () => {
  for (const song of [
    phraseOf([[0, "D"]]),
    phraseOf([
      [0, "DK"],
      [BAR, "DK"],
    ]),
  ]) {
    expect((await select([], song)).record).toMatchObject({
      calls: 0,
      status: "no-choice",
    })
  }
})
