import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp } from "../src/server/app"
import { createLibrary } from "../src/server/library"
import type { SongSummary } from "../src/shared/contract"
import { chartOf } from "./helpers"

let root: string
let app: ReturnType<typeof createApp>

async function put(path: string, content: string | object) {
  await mkdir(join(root, path, ".."), { recursive: true })
  const text = typeof content === "string" ? content : JSON.stringify(content)
  await Bun.write(join(root, path), text)
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "simulator-"))
  await put("Secret.json", "secret")
  await put("songs/夜の曲/audio.mp3", "sound")
  await put("songs/夜の曲/easy.json", chartOf([[0, 0]]))
  await put(
    "songs/夜の曲/expert.json",
    chartOf(
      [
        [0, 0],
        [240, 1],
      ],
      { difficulty: "expert" },
    ),
  )
  await put("songs/夜の曲/normal.json", "{ broken")
  await put("songs/夜の曲/memo.txt", "private")
  await put("songs/譜面なし/audio.wav", "sound")
  await put("songs/音源なし/easy.json", chartOf([[0, 0]]))
  app = createApp(createLibrary(join(root, "songs")))
})

afterAll(() => rm(root, { recursive: true }))

describe("GET /api/songs", () => {
  test("音源と譜面がそろったフォルダだけを、読める譜面の数とともに返す", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    const songs = (await (
      await app.request("/api/songs")
    ).json()) as SongSummary[]
    expect(songs).toEqual([
      {
        id: "夜の曲",
        audioFile: "audio.mp3",
        durationMs: 10_000,
        bpm: 120,
        noteCounts: { easy: 1, expert: 2 },
      },
    ])
    expect(warn.mock.calls[0]?.[0]).toContain("normal.json")
    warn.mockRestore()
  })

  test("曲のフォルダがまだなければ空の一覧を返す", async () => {
    const empty = createApp(createLibrary(join(root, "missing")))
    expect(await (await empty.request("/api/songs")).json()).toEqual([])
  })
})

describe("GET /songs/:id/:name", () => {
  const get = (id: string, name: string) =>
    app.request(`/songs/${encodeURIComponent(id)}/${encodeURIComponent(name)}`)

  test("音源と譜面を返す", async () => {
    expect(await (await get("夜の曲", "audio.mp3")).text()).toBe("sound")
    expect((await get("夜の曲", "easy.json")).status).toBe(200)
  })

  test("曲のファイル以外と、フォルダの外は返さない", async () => {
    for (const [id, name] of [
      ["夜の曲", "memo.txt"],
      ["夜の曲", "master.json"],
      ["夜の曲", "../../Secret.json"],
      ["..", "easy.json"],
      ["../songs/夜の曲", "easy.json"],
      ["存在しない曲", "easy.json"],
    ] as const) {
      expect((await get(id, name)).status, `${id}/${name}`).toBe(404)
    }
  })
})
