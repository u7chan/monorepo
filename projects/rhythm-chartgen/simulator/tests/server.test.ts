import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { chmod, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { extname, join } from "node:path"
import { createApp } from "../src/server/app"
import {
  ChartgenCommandError,
  type ChartgenRunner,
} from "../src/server/chartgen"
import {
  createLibrary,
  LibraryError,
  sanitizeSongId,
  toWriteError,
} from "../src/server/library"
import type { BuildOptions, SongSummary } from "../src/shared/contract"
import { chartOf } from "./helpers"

let root: string
let app: ReturnType<typeof createApp>

async function put(path: string, content: string | object) {
  await mkdir(join(root, path, ".."), { recursive: true })
  const text = typeof content === "string" ? content : JSON.stringify(content)
  await Bun.write(join(root, path), text)
}

function fakeRunner(
  calls: { kind: "build" | "demo"; options?: BuildOptions }[],
  opts: { failWith?: Error } = {},
): ChartgenRunner {
  return {
    async build(audioPath, outputDir, options) {
      calls.push({ kind: "build", options })
      if (opts.failWith) throw opts.failWith
      await mkdir(outputDir, { recursive: true })
      const ext = extname(audioPath).toLowerCase()
      await copyFile(audioPath, join(outputDir, `audio${ext}`))
      const bpm = options?.bpm ?? 140
      const offsetMs = options?.offsetMs ?? 120
      const master = {
        version: 1,
        audio: { durationMs: 10_000, offsetMs },
        timing: {
          ppq: 480,
          tempoMap: [{ tick: 0, bpm }],
          timeSignature: [4, 4],
        },
        events: [{ id: "e0001", timeMs: offsetMs, tick: 0, importance: 1 }],
        analysis: {
          settings: {
            bpm: options?.bpm ?? null,
            offsetMs: options?.offsetMs ?? null,
          },
        },
      }
      await Bun.write(join(outputDir, "master.json"), JSON.stringify(master))
      await Bun.write(
        join(outputDir, "easy.json"),
        JSON.stringify(
          chartOf([[0, 0]], {
            difficulty: "easy",
            tempoMap: [{ tick: 0, bpm }],
            offsetMs,
          }),
        ),
      )
      await Bun.write(
        join(outputDir, "normal.json"),
        JSON.stringify(
          chartOf(
            [
              [0, 0],
              [240, 1],
            ],
            {
              difficulty: "normal",
              tempoMap: [{ tick: 0, bpm }],
              offsetMs,
            },
          ),
        ),
      )
      await Bun.write(
        join(outputDir, "expert.json"),
        JSON.stringify(
          chartOf(
            [
              [0, 0],
              [240, 1],
              [480, 2],
            ],
            {
              difficulty: "expert",
              tempoMap: [{ tick: 0, bpm }],
              offsetMs,
            },
          ),
        ),
      )
    },
    async demo(outputPath) {
      calls.push({ kind: "demo" })
      if (opts.failWith) throw opts.failWith
      await Bun.write(outputPath, "RIFF-demo")
    },
  }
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

describe("曲の一覧の Seed", () => {
  test("譜面の生成に使った Seed を返す", async () => {
    await put("seeded/曲/audio.wav", "sound")
    await put("seeded/曲/easy.json", {
      ...chartOf([[0, 0]]),
      generation: { settings: { seed: 7 } },
    })
    const seeded = createApp(createLibrary(join(root, "seeded")))
    const [song] = (await (
      await seeded.request("/api/songs")
    ).json()) as SongSummary[]
    expect(song?.seed).toBe(7)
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

describe("曲のインポート・デモ作成・再生成・削除", () => {
  test("sanitizeSongId は危険な文字や先頭ドットを取り除く", () => {
    expect(sanitizeSongId("  ../foo/bar\\baz  ")).toBe("foo bar baz")
    expect(sanitizeSongId("...hidden")).toBe("hidden")
    expect(sanitizeSongId(". ..")).toBe("Untitled")
    expect(sanitizeSongId(". .hidden")).toBe("hidden")
    expect(sanitizeSongId("..")).toBe("Untitled")
    expect(sanitizeSongId("   ")).toBe("Untitled")
  })

  test("POST /api/songs で音源をインポートし、同名なら連番を振る", async () => {
    const dir = join(root, "import-test")
    const calls: { kind: "build" | "demo"; options?: BuildOptions }[] = []
    const writeApp = createApp(createLibrary(dir, fakeRunner(calls)))

    const form = new FormData()
    form.set(
      "audio",
      new File(["dummy-mp3"], "Neon Drive.mp3", { type: "audio/mpeg" }),
    )
    form.set("bpm", "128")
    form.set("offsetMs", "-45.5")
    form.set("timeSignature", "3/4")
    form.set("seed", "7")

    const first = await writeApp.request("/api/songs", {
      method: "POST",
      body: form,
    })
    expect(first.status).toBe(201)
    const firstSong = (await first.json()) as SongSummary
    expect(firstSong.id).toBe("Neon Drive")
    expect(firstSong.bpm).toBe(128)
    expect(firstSong.noteCounts).toEqual({ easy: 1, normal: 2, expert: 3 })
    expect(calls[0]).toEqual({
      kind: "build",
      options: { bpm: 128, offsetMs: -45.5, timeSignature: "3/4", seed: 7 },
    })

    const secondForm = new FormData()
    secondForm.set(
      "audio",
      new File(["dummy-mp3-2"], "Neon Drive.mp3", { type: "audio/mpeg" }),
    )
    const second = await writeApp.request("/api/songs", {
      method: "POST",
      body: secondForm,
    })
    expect(second.status).toBe(201)
    expect(((await second.json()) as SongSummary).id).toBe("Neon Drive (2)")
  })

  test("非対応形式・空ファイル・不正オプションは 400 を返す", async () => {
    const dir = join(root, "invalid-test")
    const writeApp = createApp(createLibrary(dir, fakeRunner([])))

    const badExt = new FormData()
    badExt.set("audio", new File(["hello"], "song.m4a", { type: "audio/mp4" }))
    expect(
      (await writeApp.request("/api/songs", { method: "POST", body: badExt }))
        .status,
    ).toBe(400)

    const empty = new FormData()
    empty.set("audio", new File([], "empty.wav", { type: "audio/wav" }))
    expect(
      (await writeApp.request("/api/songs", { method: "POST", body: empty }))
        .status,
    ).toBe(400)

    const badBpm = new FormData()
    badBpm.set("audio", new File(["x"], "ok.wav", { type: "audio/wav" }))
    badBpm.set("bpm", "999")
    expect(
      (await writeApp.request("/api/songs", { method: "POST", body: badBpm }))
        .status,
    ).toBe(400)
  })

  test("chartgen のエラーはメッセージを返してゴミフォルダを残さない", async () => {
    const dir = join(root, "fail-test")
    const writeApp = createApp(
      createLibrary(
        dir,
        fakeRunner([], {
          failWith: new ChartgenCommandError("音源が無音です", 400),
        }),
      ),
    )

    const form = new FormData()
    form.set("audio", new File(["silent"], "Silent.wav", { type: "audio/wav" }))
    const res = await writeApp.request("/api/songs", {
      method: "POST",
      body: form,
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "音源が無音です" })
    expect(await (await writeApp.request("/api/songs")).json()).toEqual([])
  })

  test("POST /api/songs/demo -> rebuild -> DELETE の一連が動作する", async () => {
    const dir = join(root, "lifecycle-test")
    const calls: { kind: "build" | "demo"; options?: BuildOptions }[] = []
    const writeApp = createApp(createLibrary(dir, fakeRunner(calls)))

    const created = await writeApp.request("/api/songs/demo", {
      method: "POST",
    })
    expect(created.status).toBe(201)
    const demo = (await created.json()) as SongSummary
    expect(demo.id).toBe("Demo")
    expect(demo.audioFile).toBe("audio.wav")

    const rebuilt = await writeApp.request(
      `/api/songs/${encodeURIComponent(demo.id)}/rebuild`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bpm: 174, offsetMs: 50, seed: 3 }),
      },
    )
    expect(rebuilt.status).toBe(200)
    const updated = (await rebuilt.json()) as SongSummary
    expect(updated.bpm).toBe(174)

    const deleted = await writeApp.request(
      `/api/songs/${encodeURIComponent(demo.id)}`,
      { method: "DELETE" },
    )
    expect(deleted.status).toBe(204)
    expect(await (await writeApp.request("/api/songs")).json()).toEqual([])

    const missing = await writeApp.request("/api/songs/Demo", {
      method: "DELETE",
    })
    expect(missing.status).toBe(404)
  })

  test("ドット混じりの曲名でも保存先がルート直下に収まる", async () => {
    const dir = join(root, "dot-name-test", "songs")
    const writeApp = createApp(createLibrary(dir, fakeRunner([])))

    for (const [name, expectedId] of [
      [". ..", "Untitled"],
      [". .hidden", "hidden"],
    ] as const) {
      const form = new FormData()
      form.set("audio", new File(["wav"], "track.wav", { type: "audio/wav" }))
      form.set("name", name)
      const res = await writeApp.request("/api/songs", {
        method: "POST",
        body: form,
      })
      expect(res.status).toBe(201)
      expect(((await res.json()) as SongSummary).id).toBe(expectedId)
    }

    const songs = (await (
      await writeApp.request("/api/songs")
    ).json()) as SongSummary[]
    expect(songs.map((song) => song.id)).toEqual(["hidden", "Untitled"])
  })

  test("DELETE は一覧対象外のフォルダを消さず、混在ファイルも巻き込まない", async () => {
    const dir = join(root, "safe-delete-test")
    await mkdir(join(dir, "backup"), { recursive: true })
    await Bun.write(join(dir, "backup", "important.txt"), "keep")
    await mkdir(join(dir, "audio-only"), { recursive: true })
    await Bun.write(join(dir, "audio-only", "audio.wav"), "keep")
    await mkdir(join(dir, "mixed-song"), { recursive: true })
    await Bun.write(join(dir, "mixed-song", "audio.mp3"), "sound")
    await Bun.write(
      join(dir, "mixed-song", "easy.json"),
      JSON.stringify(chartOf([[0, 0]])),
    )
    await Bun.write(join(dir, "mixed-song", "memo.txt"), "keep-me")

    const writeApp = createApp(createLibrary(dir, fakeRunner([])))

    expect(
      (await writeApp.request("/api/songs/backup", { method: "DELETE" }))
        .status,
    ).toBe(404)
    expect(await Bun.file(join(dir, "backup", "important.txt")).exists()).toBe(
      true,
    )

    expect(
      (await writeApp.request("/api/songs/audio-only", { method: "DELETE" }))
        .status,
    ).toBe(404)
    expect(await Bun.file(join(dir, "audio-only", "audio.wav")).exists()).toBe(
      true,
    )

    expect(
      (await writeApp.request("/api/songs/mixed-song", { method: "DELETE" }))
        .status,
    ).toBe(204)
    expect(await Bun.file(join(dir, "mixed-song", "audio.mp3")).exists()).toBe(
      false,
    )
    expect(await Bun.file(join(dir, "mixed-song", "easy.json")).exists()).toBe(
      false,
    )
    expect(await Bun.file(join(dir, "mixed-song", "memo.txt")).exists()).toBe(
      true,
    )
    expect(await (await writeApp.request("/api/songs")).json()).toEqual([])
  })

  test("EROFS や権限エラーを案内付きの LibraryError へ変換する", () => {
    const erofs = Object.assign(new Error("read-only"), { code: "EROFS" })
    const mappedErofs = toWriteError(erofs)
    expect(mappedErofs).toBeInstanceOf(LibraryError)
    expect(mappedErofs?.status).toBe(500)
    expect(mappedErofs?.message).toContain("読み取り専用")

    const eacces = Object.assign(new Error("denied"), { code: "EACCES" })
    const mappedEacces = toWriteError(eacces)
    expect(mappedEacces).toBeInstanceOf(LibraryError)
    expect(mappedEacces?.message).toContain("書き込み権限")

    expect(toWriteError(new Error("other"))).toBeUndefined()
  })

  // root 実行のテスト環境では chmod 0555 でも書き込みが通るためスキップする
  test.skipIf(process.getuid?.() === 0)(
    "書き込み不可の保存先では chartgen 実行前にエラーを返す",
    async () => {
      const dir = join(root, "readonly-test")
      await mkdir(dir, { recursive: true })
      await chmod(dir, 0o555)
      try {
        const calls: { kind: "build" | "demo"; options?: BuildOptions }[] = []
        const writeApp = createApp(createLibrary(dir, fakeRunner(calls)))

        const form = new FormData()
        form.set("audio", new File(["wav"], "track.wav", { type: "audio/wav" }))
        const imported = await writeApp.request("/api/songs", {
          method: "POST",
          body: form,
        })
        expect(imported.status).toBe(500)
        expect(((await imported.json()) as { error: string }).error).toContain(
          "書き込み権限",
        )

        const demo = await writeApp.request("/api/songs/demo", {
          method: "POST",
        })
        expect(demo.status).toBe(500)
        expect(calls).toEqual([])
      } finally {
        await chmod(dir, 0o755)
      }
    },
  )
})

test("主旋律比較は専用ヘッダーを要求し、未登録の曲を解析しない", async () => {
  const url = "/api/songs/missing/melody"
  expect((await app.request(url, { method: "POST" })).status).toBe(400)
  expect(
    (
      await app.request(url, {
        method: "POST",
        headers: { "X-Chartgen": "melody" },
      })
    ).status,
  ).toBe(404)
})
