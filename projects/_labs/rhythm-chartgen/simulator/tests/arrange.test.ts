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
    return ["mirror"]
  }
  const result = await generateArrangement(master, chart, ai, choose, signal)
  expect(result.calls).toBe(1)
  expect(result.chart.notes.at(-1)).toEqual(chart.notes.at(-1))
  const solo = await generateArrangement(
    master,
    { ...chart, notes: chart.notes.slice(0, 4) },
    ai,
    async () => {
      throw new Error()
    },
    signal,
  )
  expect(solo.calls).toBe(0)
})

test("AI の全曲指定・無効な回答・キー未設定を拒み、原本を上書きしない", async () => {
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
    expect(calls).toBe(0)
    expect((await post(app, 1)).status).toBe(400)
    expect(calls).toBe(1)
    expect(await Bun.file(path).json()).toEqual(chart)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
