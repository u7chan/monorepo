import { expect, test } from "bun:test"
import { readChart } from "../src/client/importChart"
import { createTrack } from "../src/client/game/session"
import { chartOf } from "./helpers"

const song = chartOf([], { offsetMs: 100 })
test("保存した EXPERT の使用レーンが1本でも打鍵時刻と配置を保つ", () => {
  const chart = chartOf(
    [
      [0, 3],
      [480, 3],
    ],
    { difficulty: "expert", offsetMs: 100 },
  )
  const imported = readChart(JSON.stringify(chart), song)
  expect(imported).toEqual(chart)
  const track = createTrack(imported)
  expect([...track.times]).toEqual([100, 600])
  expect([...track.lanes]).toEqual([3, 3])
})

test("不正な JSON を拒否する", () => {
  expect(() => readChart("{", song)).toThrow("構文")
})

test.each([
  [{ ...song, version: 2 }, "version"],
  [{ ...song, laneCount: 1 }, "レーン"],
  [{ ...song, difficulty: "hard" }, "難易度"],
  [chartOf([]), "オフセット"],
  [chartOf([], { offsetMs: 100, tempoMap: [{ tick: 0, bpm: 130 }] }), "テンポ"],
  [{ ...song, notes: [null] }, "tap"],
  [chartOf([[0, 4]], { offsetMs: 100 }), "lane"],
  [
    chartOf(
      [
        [0, 1],
        [0, 1],
      ],
      { offsetMs: 100 },
    ),
    "重複",
  ],
  [chartOf([[9600, 1]], { offsetMs: 100 }), "範囲外"],
] as const)("読み込めない理由を示す %#", (chart, reason) => {
  expect(() => readChart(JSON.stringify(chart), song)).toThrow(reason)
})
