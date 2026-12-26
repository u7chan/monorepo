import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp } from "../src/server/app"
import { generateArrangement, type Choose } from "../src/server/arrange"
import { createLibrary } from "../src/server/library"
import { chartOf } from "./helpers"

const base = chartOf(
  [
    [0, 0],
    [240, 1],
    [480, 2],
    [720, 3],
    [960, 1],
    [1200, 0],
    [1440, 2],
    [1680, 3],
    [7680, 2],
  ],
  { difficulty: "expert" },
)
const chart = { ...base, generation: { settings: { jackGapMs: 160 } } }
const event = {
  id: "e0001",
  tick: 0,
  strength: 1,
  importance: 1,
  bands: { low: 0, mid: 1, high: 0 },
}
const master = {
  version: 1,
  audio: base.audio,
  timing: base.timing,
  events: [event],
}
const signal = new AbortController().signal
const ai = { mode: "ai", start: 1, rolls: false }

test("キーなしでも全曲に適用でき、末尾の短い区間と元譜面を保持する", async () => {
  for (const bars of [9, 10, 11, 12, 17]) {
    const audio = { durationMs: bars * 2000, offsetMs: 0 }
    const last = { ...base.notes[0]!, tick: (bars - 1) * 1920 }
    const original = { ...chart, audio, notes: [...base.notes, last] }
    const copy = structuredClone(original)
    const result = await generateArrangement(
      { ...master, audio },
      original,
      { mode: "pattern", start: 0, rolls: false },
      undefined,
      signal,
    )
    expect(result.chart.notes.map((n) => n.tick)).toEqual(
      original.notes.map((n) => n.tick),
    )
    expect(original).toEqual(copy)
    expect(result.calls).toBe(0)
  }
})

test("16分8打の抜けは補完を選んだときだけ拾い直す", async () => {
  const events = Array.from({ length: 8 }, (_, i) => ({
    ...event,
    id: "e" + i,
    tick: i * 120,
  }))
  const original = {
    ...chart,
    notes: chart.notes
      .slice(0, 4)
      .map((n, i) => ({ ...n, sourceEventIds: ["e" + i * 2] })),
  }
  for (const rolls of [true, false]) {
    const result = await generateArrangement(
      { ...master, events },
      original,
      { mode: "pattern", start: 1, rolls },
      undefined,
      signal,
    )
    expect(result.restored).toBe(rolls ? 1 : 0)
    expect(result.chart.notes.map((n) => n.tick)).toEqual(
      (rolls ? events : original.notes).map((n) => n.tick),
    )
  }
})

test("AI は選択区間で1回だけ候補を選び、範囲外を変えない", async () => {
  const choose: Choose = async (prompt) => {
    expect(prompt).not.toContain("e0001")
    expect(prompt).not.toContain("sourceEventIds")
    return ["current", "mirror"]
  }
  const result = await generateArrangement(master, chart, ai, choose, signal)
  expect(result.calls).toBe(1)
  expect(result.chart.notes.at(-1)).toEqual(chart.notes.at(-1))
  const solo = await generateArrangement(
    master,
    { ...chart, notes: chart.notes.slice(0, 4) },
    ai,
    async () => ["flip"],
    signal,
  )
  expect(solo.calls).toBe(1)
})

test("AI の無効な回答・キー未設定を拒み、原本を上書きしない", async () => {
  const root = await mkdtemp(join(tmpdir(), "arrange-"))
  try {
    const path = join(root, "Song", "expert.json")
    await Bun.write(path, JSON.stringify(chart))
    await Bun.write(join(root, "Song", "master.json"), JSON.stringify(master))
    const library = createLibrary(root)
    let calls = 0
    const app = createApp(library, async () => {
      calls++
      return ["unknown"]
    })
    function post(target: typeof app, start: number) {
      return target.request("/api/songs/Song/arrange", {
        method: "POST",
        headers: {
          "X-Chartgen": "arrange",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...ai, start }),
      })
    }
    expect((await post(app, 0)).status).toBe(400)
    expect((await post(createApp(library), 1)).status).toBe(400)
    expect(calls).toBe(1)
    expect((await post(app, 1)).status).toBe(400)
    expect(calls).toBe(2)
    expect(await Bun.file(path).json()).toEqual(chart)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("全曲の各区間に指示と打数を送り、末尾の4小節も処理する", async () => {
  const audio = { durationMs: 20000, offsetMs: 0 }
  const original = {
    ...chart,
    audio,
    notes: [...chart.notes, { ...chart.notes[0]!, tick: 9 * 1920 }],
  }
  const ranges: number[][] = []
  const result = await generateArrangement(
    { ...master, audio },
    original,
    { ...ai, start: 0, instruction: "交互に" },
    async (prompt) => {
      const data = JSON.parse(prompt.split("\n").at(-1)!)
      expect(data.instruction).toBe("交互に")
      expect(data.density).toHaveLength(10)
      ranges.push(data.bars)
      return data.groups.map(() => "flip")
    },
    signal,
  )
  expect(ranges).toEqual([
    [1, 6],
    [7, 10],
  ])
  expect(result.chart.notes.at(-1)?.lane).toBe(3)
})

test("追加指示は前回の譜面から打数を調整し、対象外の配置を維持する", async () => {
  const notes = structuredClone(chart.notes)
  notes.at(-1)!.lane = 1
  const result = await generateArrangement(
    master,
    chart,
    { ...ai, notes },
    async () => ["light", "accent"],
    signal,
  )
  expect(result.chart.notes.map((n) => n.tick)).toEqual([
    0, 480, 960, 960, 1200, 1440, 1680, 7680,
  ])
  expect(result.chart.notes.at(-1)?.lane).toBe(1)
})

test("不正な指示や区間をモデルに渡さない", async () => {
  for (const input of [
    { instruction: 42 },
    { instruction: "x".repeat(1001) },
    { end: 9 },
    { end: 2 },
  ]) {
    await expect(
      generateArrangement(
        master,
        chart,
        { ...ai, ...input },
        async () => [],
        signal,
      ),
    ).rejects.toThrow("対象の小節")
  }
})

test("中止された全曲処理は次の区間に進まない", async () => {
  const controller = new AbortController()
  let calls = 0
  await expect(
    generateArrangement(
      master,
      chart,
      { ...ai, start: 0 },
      async () => {
        calls++
        controller.abort()
        return []
      },
      controller.signal,
    ),
  ).rejects.toThrow()
  expect(calls).toBe(1)
})

test("後続の区間で同じリズムの直近の生成結果を再利用できる", async () => {
  const audio = { durationMs: 24000, offsetMs: 0 }
  const first = base.notes.slice(0, 4)
  const original = {
    ...chart,
    audio,
    notes: [
      ...first,
      ...first.map((n) => ({ ...n, tick: n.tick + 11 * 1920 })),
    ],
  }
  const result = await generateArrangement(
    { ...master, audio },
    original,
    { ...ai, start: 0 },
    async (prompt) => {
      const data = JSON.parse(prompt.split("\n").at(-1)!)
      if (data.bars[0] === 1) return ["flip"]
      expect(data.groups[0].options.previous).toBe("K J F D")
      return ["previous"]
    },
    signal,
  )
  expect(result.chart.notes.map((n) => n.lane)).toEqual([
    3, 2, 1, 0, 3, 2, 1, 0,
  ])
})
