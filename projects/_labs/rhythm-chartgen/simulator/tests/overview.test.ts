import { expect, test } from "bun:test"
import { overview } from "../src/client/game/overview"
import { createTrack } from "../src/client/game/session"
import { createTimeline } from "../src/shared/timeline"
import { chartOf } from "./helpers"

const bar = 1920
const timeline = createTimeline(chartOf([]).timing, 0)
const left = createTrack(
  chartOf([
    [bar - 120, 1],
    [bar, 0],
    [bar, 2],
    [bar * 4 + 480, 3],
    [bar * 5, 0],
  ]),
)
const right = createTrack(
  chartOf([
    [bar - 120, 1],
    [bar, 1],
    [bar, 3],
    [bar * 4 + 480, 3],
    [bar * 5, 0],
  ]),
)

test("区間の先頭を含み、次の小節の頭は除外し、同時押しの配置差を1行にまとめる", () => {
  const view = overview(timeline, [2, 5], left, right, false, 12000)
  expect(view.slots).toHaveLength(2)
  expect(view.slots[0]).toMatchObject({
    at: 0,
    left: [0, 2],
    right: [1, 3],
    changed: true,
  })
  expect(view.slots[1]).toMatchObject({ at: 13 / 16, changed: false })
  expect(view.beats.map((b) => b.number).filter(Boolean)).toEqual([2, 3, 4, 5])
})

test("前後の打鍵を表示しても対象区間の鍵ごとの集計を変えない", () => {
  const view = overview(timeline, [2, 5], left, right, true, 12000)
  expect(view.slots.map((s) => s.outside)).toEqual([true, false, false, true])
  expect(view.counts).toEqual([
    [1, 0, 1, 1],
    [0, 1, 0, 2],
  ])
  expect(view.fraction(bar)).toBeCloseTo(1 / 6)
  expect(view.fraction(5 * bar)).toBeCloseTo(5 / 6)
})

test("先頭と曲末を越える余白を足さず、テンポが変わっても小節の高さをそろえる", () => {
  const tempo = createTimeline(
    chartOf([], {
      tempoMap: [
        { tick: 0, bpm: 120 },
        { tick: bar * 2, bpm: 60 },
      ],
    }).timing,
    0,
  )
  const view = overview(tempo, [1, 4], left, left, true, 12000)
  expect(view.from).toBe(0)
  expect(view.to).toBe(bar * 4)
  expect(view.fraction(tempo.toTick(4000))).toBe(0.5)
  expect(view.slots.every((s) => !s.changed)).toBe(true)
})

test("最終小節とループ終端の直前まで描き、前後の打鍵を集計から外す", () => {
  const track = createTrack(
    chartOf([
      [3 * bar, 0],
      [4 * bar, 0],
      [7 * bar, 1],
      [8 * bar - 120, 2],
      [8 * bar, 3],
      [9 * bar - 120, 1],
      [9 * bar, 2],
    ]),
  )
  const view = overview(timeline, [5, 8], track, track, true, 24000)
  expect(view.beats.filter((b) => b.number).map((b) => b.number)).toEqual([
    4, 5, 6, 7, 8, 9,
  ])
  expect(view.slots.map((s) => s.tick)).toEqual(track.ticks.slice(0, -1))
  expect(view.slots.filter((s) => !s.outside).map((s) => s.tick)).toEqual([
    4 * bar,
    7 * bar,
    8 * bar - 120,
  ])
  expect(view.slots.at(-1)!.at).toBeCloseTo(95 / 96)
})

test("左右の片側打鍵と同時押し数の差を配置差から分け、後続の一致を保つ", () => {
  const a = createTrack(
    chartOf([
      [0, 1],
      [240, 0],
      [240, 1],
      [360, 2],
      [480, 3],
    ]),
  )
  const b = createTrack(
    chartOf([
      [120, 2],
      [240, 1],
      [360, 1],
      [480, 3],
    ]),
  )
  const view = overview(timeline, [1, 4], a, b, false, 12000)
  expect(view.slots.map((s) => s.kind)).toEqual([
    "left",
    "right",
    "count",
    "placement",
    null,
  ])
  expect(view.counts).toEqual([
    [1, 2, 1, 1],
    [0, 2, 1, 1],
  ])
  expect(
    overview(timeline, [1, 4], b, a, false, 12000).slots.map((s) => s.kind),
  ).toEqual(["right", "left", "count", "placement", null])
})
