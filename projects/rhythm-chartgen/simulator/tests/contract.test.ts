import { describe, expect, test } from "bun:test"
import { parseChart, parseMaster } from "../src/shared/contract"
import { createTimeline, sameTiming, waitBefore } from "../src/shared/timeline"
import { chartOf } from "./helpers"

describe("parseChart", () => {
  test("対応していない版と、4 レーン以外の譜面を拒む", () => {
    const chart = chartOf([[0, 0]])
    expect(parseChart(chart)).toEqual(chart)
    expect(() => parseChart({ ...chart, version: 2 })).toThrow("version: 2")
    expect(() => parseChart({ ...chart, laneCount: 6 })).toThrow("4 レーン")
    expect(() => parseMaster(null)).toThrow("対応していない")
  })
})

describe("sameTiming", () => {
  const { timing } = chartOf([], {
    tempoMap: [
      { tick: 0, bpm: 120 },
      { tick: 960, bpm: 150 },
    ],
  })
  test("時間軸とテンポ要素のキー順が違っても同じ値なら一致する", () => {
    expect(
      sameTiming(timing, {
        timeSignature: [4, 4],
        tempoMap: [
          { bpm: 120, tick: 0 },
          { bpm: 150, tick: 960 },
        ],
        ppq: 480,
      }),
    ).toBe(true)
  })
  test("解像度、拍子、テンポの件数・順序・位置・速度の違いを区別する", () => {
    for (const diff of [
      { ppq: 240 },
      { timeSignature: [3, 4] },
      { timeSignature: [4, 8] },
      { tempoMap: timing.tempoMap.slice(0, 1) },
      { tempoMap: timing.tempoMap.toReversed() },
      { tempoMap: [timing.tempoMap[0]!, { tick: 480, bpm: 150 }] },
      { tempoMap: [timing.tempoMap[0]!, { tick: 960, bpm: 180 }] },
    ] satisfies Partial<typeof timing>[])
      expect(sameTiming(timing, { ...timing, ...diff })).toBe(false)
  })
})

describe("createTimeline", () => {
  const { timing, audio } = chartOf([], {
    offsetMs: 100,
    tempoMap: [
      { tick: 0, bpm: 120 },
      { tick: 960, bpm: 240 },
      { tick: 1440, bpm: 60 },
    ],
  })
  const timeline = createTimeline(timing, audio.offsetMs)

  test("テンポが変わる曲でも tick と時刻を相互に変換できる", () => {
    for (const [tick, ms] of [
      [0, 100],
      [480, 600],
      [960, 1100],
      [1200, 1225],
      [1440, 1350],
      [1920, 2350],
    ] as const) {
      expect(timeline.toMs(tick)).toBeCloseTo(ms)
      expect(timeline.toTick(ms)).toBeCloseTo(tick)
    }
  })

  test("最初の小節より前は負の tick になる", () => {
    expect(timeline.toTick(0)).toBeCloseTo(-96)
  })
})

test("待ちの長さは、途中でテンポが変わっても拍数で決まる", () => {
  const timeline = createTimeline(
    {
      ppq: 480,
      tempoMap: [
        { tick: 0, bpm: 120 },
        { tick: 960, bpm: 60 },
      ],
      timeSignature: [4, 4],
    },
    0,
  )
  expect(waitBefore(timeline, 0, 4)).toBeCloseTo(2000)
  expect(waitBefore(timeline, 2000, 2)).toBeCloseTo(1500)
  expect(waitBefore(timeline, 3000.013, 0)).toBe(0)
})
