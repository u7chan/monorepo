import { describe, expect, test } from "bun:test"
import { checkOriginal, parseChart, parseMaster } from "@arrange/tools/contract"
import { extractPhrase } from "@arrange/tools/phrase"
import { BAR, every, songOf } from "./helpers"

describe("extractPhrase", () => {
  test("同じ tick の打鍵をまとめ、位置・特徴・打鍵数を返す", () => {
    const song = songOf([
      [BAR, "DK"],
      [BAR + 720, "F"],
    ])
    song.master.events[0] = {
      ...song.master.events[0]!,
      strength: 0.9,
      importance: 0.8,
      bands: { low: 1, mid: 0.5, high: 0 },
    }
    const { slots } = extractPhrase(song, [2, 5])
    expect(slots).toEqual([
      {
        index: 0,
        bar: 2,
        beat: 1,
        tick: BAR,
        timeMs: BAR,
        offsetTicks: 0,
        gapMs: null,
        noteCount: 2,
        lanes: [0, 3],
        keys: "DK",
        sourceEventIds: ["e0001"],
        strength: 0.9,
        importance: 0.8,
        bands: { low: 1, mid: 0.5, high: 0 },
      },
      expect.objectContaining({
        index: 1,
        bar: 2,
        beat: 2.5,
        offsetTicks: 720,
        gapMs: 720,
        noteCount: 1,
        keys: "F",
      }),
    ])
  })

  test("1 か所に複数の発音があるときは、いちばん強い値を使う", () => {
    const song = songOf([[0, "D"]])
    song.master.events.push({
      id: "extra",
      tick: 0,
      strength: 0.2,
      importance: 0.9,
      bands: { low: 0, mid: 0.7, high: 0 },
    })
    song.chart.notes[0]!.sourceEventIds.push("extra")
    expect(extractPhrase(song, [1, 4]).slots[0]).toMatchObject({
      sourceEventIds: ["e0001", "extra"],
      strength: 0.5,
      importance: 0.9,
      bands: { low: 0.1, mid: 0.7, high: 0.3 },
    })
  })

  test("区間の途中でテンポが変わっても、実時間で間隔を測る", () => {
    const song = songOf(every(480, "DFJK"), {
      offsetMs: 100,
      tempoMap: [
        { tick: 0, bpm: 125 },
        { tick: 720, bpm: 250 },
      ],
    })
    const { slots, tempo } = extractPhrase(song, [1, 4])
    expect(slots.map(({ timeMs }) => timeMs)).toEqual([100, 580, 940, 1180])
    expect(slots.map(({ gapMs }) => gapMs)).toEqual([null, 480, 360, 240])
    expect(tempo).toMatchObject([
      { bar: 1, beat: 1, bpm: 125 },
      { bar: 1, beat: 2.5, bpm: 250 },
    ])
  })

  test("区間の前後から、各鍵のいちばん近い打鍵を拾う", () => {
    const song = songOf([
      [BAR - 960, "DJ"],
      [BAR - 240, "D"],
      [BAR, "F"],
      [BAR * 5 - 100, "J"],
      [BAR * 5, "FK"],
      [BAR * 5 + 480, "K"],
    ])
    const { slots, before, after } = extractPhrase(song, [2, 5])
    expect(slots.map(({ keys }) => keys)).toEqual(["F", "J"])
    expect(slots[0]!.gapMs).toBe(240)
    expect(before).toMatchObject([
      { key: "D", tick: BAR - 240, gapMs: 240 },
      null,
      { key: "J", tick: BAR - 960, gapMs: 960 },
      null,
    ] as object[])
    expect(after).toMatchObject([
      null,
      { key: "F", tick: BAR * 5, gapMs: 100 },
      null,
      { key: "K", tick: BAR * 5, gapMs: 100 },
    ] as object[])
  })

  test("4〜8 小節でない区間、曲の外、打鍵のない区間を拒む", () => {
    const song = songOf([[0, "D"]])
    for (const bars of [
      [1, 3],
      [1, 9],
      [0, 4],
      [5, 2],
    ] as [number, number][]) {
      expect(() => extractPhrase(song, bars)).toThrow("4〜8 小節")
    }
    expect(() => extractPhrase(song, [30, 33])).toThrow("曲の終わり")
    expect(() => extractPhrase(song, [2, 5])).toThrow("打鍵がありません")
  })
})

describe("入力の JSON", () => {
  test("版、レーン数、形の違う JSON を、場所を添えて拒む", () => {
    const { master, chart } = songOf([[0, "D"]])
    expect(parseChart(chart)).toBe(chart)
    expect(parseMaster(master)).toBe(master)
    expect(() => parseChart({ ...chart, version: 2 })).toThrow("version")
    expect(() => parseChart({ ...chart, laneCount: 6 })).toThrow("laneCount")
    expect(() => parseChart({ ...chart, difficulty: "easy" })).toThrow(
      "difficulty",
    )
    expect(() =>
      parseChart({ ...chart, notes: [{ ...chart.notes[0], tick: 0.5 }] }),
    ).toThrow("notes[0].tick")
    expect(() => parseMaster(null)).toThrow("master.json")
  })

  test("壊れた元譜面や、master.json と組になっていない元譜面を拒む", () => {
    const { master, chart } = songOf([[0, "DF"]])
    const [first, second] = chart.notes as [
      (typeof chart.notes)[number],
      (typeof chart.notes)[number],
    ]
    const check = (notes: typeof chart.notes) => () =>
      checkOriginal({ ...chart, notes }, master)
    expect(check(chart.notes)).not.toThrow()
    expect(check([first, first])).toThrow("重複")
    expect(check([second, first])).toThrow("昇順")
    expect(check([{ ...first, lane: 4 }])).toThrow("範囲外")
    expect(check([{ ...first, sourceEventIds: ["none"] }])).toThrow("none")
    expect(() =>
      checkOriginal(chart, {
        ...master,
        audio: { ...master.audio, offsetMs: 9 },
      }),
    ).toThrow("一致しません")
  })
})
