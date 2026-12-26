import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTrack } from "../src/client/game/session"
import { differences } from "../src/client/game/differences"
import { createLibrary } from "../src/server/library"
import { loadPairs } from "../src/server/pairs"
import { lastPlayableBar, trialRange } from "../src/shared/pair"
import { createTimeline } from "../src/shared/timeline"
import { chartOf } from "./helpers"

test("同時押しの複数の差を1つの位置にまとめ、片側だけの位置も含める", () => {
  const left = createTrack(
    chartOf([
      [0, 0],
      [480, 0],
      [480, 1],
      [960, 1],
    ]),
  )
  const right = createTrack(
    chartOf([
      [0, 0],
      [480, 2],
      [480, 3],
      [960, 2],
    ]),
  )
  expect(differences(left, right)).toEqual([500, 1000])
  expect(differences(right, left)).toEqual([500, 1000])
  expect(differences(left, left)).toEqual([])
  expect(differences(left, createTrack(chartOf([])))).toEqual([0, 500, 1000])
  right.times[2] = 501
  expect(() => differences(left, right)).toThrow("打鍵時刻")
})

test("試遊区間の前後に最大1小節を含め、曲の両端に収める", () => {
  const timeline = createTimeline(chartOf([]).timing, 0)
  expect(trialRange(timeline, [5, 8], 30000)).toEqual({
    start: 6000,
    end: 18000,
  })
  expect(trialRange(timeline, [1, 4], 7800)).toEqual({ start: 0, end: 7800 })
  expect(() => trialRange(timeline, [5, 8], 4000)).toThrow("範囲外")
})

test("試遊用の番号と小節だけを読み、音源の不一致や番号の重複は拒否する", async () => {
  const root = await mkdtemp(join(tmpdir(), "pair-test-"))
  try {
    for (const id of ["1-1", "1-2"]) {
      await Bun.write(join(root, id, "audio.wav"), "same")
      await Bun.write(
        join(root, id, "expert.json"),
        JSON.stringify(chartOf([], { difficulty: "expert" })),
      )
    }
    const library = createLibrary(root)
    const pair = { left: "1-1", right: "1-2", bars: [1, 4], unused: "private" }
    const result = await loadPairs(library, [pair])
    expect(result[0]).toMatchObject({
      left: { id: "1-1" },
      right: { id: "1-2" },
      bars: [1, 4],
    })
    expect(result[0]).not.toHaveProperty("unused")
    await expect(loadPairs(library, [pair, pair])).rejects.toThrow("候補番号")
    await Bun.write(join(root, "1-2", "audio.wav"), "diff")
    await expect(loadPairs(library, [pair])).rejects.toThrow("音源")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("譜面とデコード音源のどちらかが小節境界で終われば次の小節を含めない", () => {
  const chart = chartOf([], { tempoMap: [{ tick: 0, bpm: 78 }] })
  const t = createTimeline(chart.timing, 0)
  const end = t.toMs(8 * t.ticksPerBar)
  expect(lastPlayableBar(t, end, end + 20)).toBe(8)
  expect(lastPlayableBar(t, end + 20, end)).toBe(8)
  expect(lastPlayableBar(t, end + 20, end + 20)).toBe(9)
})
