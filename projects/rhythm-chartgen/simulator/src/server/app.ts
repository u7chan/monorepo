import { extractMelody, lab } from "./melody"
import { generateArrangement, type Choose } from "./arrange"
import { InputError } from "./arrange/shape"
import { Hono } from "hono"
import type { BuildOptions } from "../shared/contract"
import { ChartgenCommandError } from "./chartgen"
import { type Library, LibraryError } from "./library"

const BPM_MIN = 20
const BPM_MAX = 400
const TIME_SIGNATURE = /^([2-7])\/4$/

export function createApp(library: Library, choose?: Choose) {
  let running = false
  const app = new Hono()

  app.onError((error, c) => {
    if (error instanceof InputError)
      return c.json({ error: error.message }, 400)
    if (
      error instanceof LibraryError ||
      error instanceof ChartgenCommandError
    ) {
      return c.json({ error: error.message }, error.status)
    }
    console.error(error)
    return c.json({ error: "サーバーでエラーが発生しました" }, 500)
  })

  return app
    .get("/melody/", () => new Response(Bun.file(lab + "/index.html")))
    .get("/melody/style.css", () => new Response(Bun.file(lab + "/style.css")))
    .get("/melody/manual.js", () => new Response(Bun.file(lab + "/manual.js")))
    .get("/melody/lab.js", () => new Response(Bun.file(lab + "/lab.js")))
    .post("/api/songs/:id/melody", async (c) => {
      if (c.req.header("X-Chartgen") !== "melody")
        return c.json({ error: "解析操作を確認してください" }, 400)
      if (running)
        return c.json(
          {
            error:
              "別の解析が進行中です。少し待ってから再読み込みしてください。",
          },
          409,
        )
      running = true
      try {
        const id = c.req.param("id")
        const song = (await library.list()).find((song) => song.id === id)
        const audio = song && (await library.file(id, song.audioFile))
        if (!audio?.name || !(await library.file(id, "master.json")))
          return c.json(
            { error: "音源または master.json が見つかりません" },
            404,
          )
        return c.json(await extractMelody(audio.name))
      } finally {
        running = false
      }
    })
    .get("/api/arrange", (c) => c.json({ ai: !!choose }))
    .post("/api/songs/:id/arrange", async (c) => {
      if (c.req.header("X-Chartgen") !== "arrange")
        return c.json({ error: "生成操作を確認してください" }, 400)
      if (running) return c.json({ error: "別の譜面を生成中です" }, 409)
      running = true
      try {
        const id = c.req.param("id")
        const [master, expert] = await Promise.all([
          library.file(id, "master.json"),
          library.file(id, "expert.json"),
        ])
        if (!master || !expert)
          throw new LibraryError("EXPERT 譜面が見つかりません", 404)
        const body: unknown = await c.req.json().catch(() => null)
        const result = await generateArrangement(
          await master.json(),
          await expert.json(),
          body,
          choose,
          c.req.raw.signal,
        )
        return c.json(result)
      } finally {
        running = false
      }
    })
    .get("/api/songs", async (c) => c.json(await library.list()))
    .post("/api/songs", async (c) => {
      let form: FormData
      try {
        form = await c.req.formData()
      } catch {
        throw new LibraryError("アップロードデータを読み取れませんでした", 400)
      }
      const audio = form.get("audio")
      if (!(audio instanceof File)) {
        throw new LibraryError("音声ファイルを選択してください", 400)
      }
      const name = formString(form.get("name"))
      const options = parseBuildOptions({
        bpm: formString(form.get("bpm")),
        offsetMs: formString(form.get("offsetMs")),
        timeSignature: formString(form.get("timeSignature")),
        seed: formString(form.get("seed")),
      })
      const summary = await library.importAudio({ file: audio, name, options })
      return c.json(summary, 201)
    })
    .post("/api/songs/demo", async (c) => {
      let name: string | undefined
      const contentType = c.req.header("content-type") ?? ""
      if (contentType.includes("application/json")) {
        try {
          const body = (await c.req.json()) as { name?: unknown }
          if (typeof body?.name === "string") name = body.name
        } catch {
          throw new LibraryError("リクエストの形式が正しくありません", 400)
        }
      }
      const summary = await library.createDemo(name)
      return c.json(summary, 201)
    })
    .post("/api/songs/:id/rebuild", async (c) => {
      let body: Record<string, unknown> = {}
      const contentType = c.req.header("content-type") ?? ""
      if (contentType.includes("application/json")) {
        try {
          body = (await c.req.json()) as Record<string, unknown>
        } catch {
          throw new LibraryError("リクエストの形式が正しくありません", 400)
        }
      }
      const options = parseBuildOptions(body)
      const summary = await library.rebuild(c.req.param("id"), options)
      return c.json(summary)
    })
    .delete("/api/songs/:id", async (c) => {
      const removed = await library.remove(c.req.param("id"))
      if (!removed) return c.json({ error: "曲が見つかりません" }, 404)
      return c.body(null, 204)
    })
    .get("/songs/:id/:name", async (c) => {
      const { id, name } = c.req.param()
      const file = await library.file(id, name)
      if (!file) return c.notFound()
      // 譜面を作り直した直後に、古い JSON がブラウザのキャッシュから返らないようにする
      return new Response(file, { headers: { "cache-control": "no-cache" } })
    })
}

function formString(value: FormDataEntryValue | null): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

function parseBuildOptions(raw: Record<string, unknown>): BuildOptions {
  const options: BuildOptions = {}

  const bpm = parseOptionalNumber(raw.bpm, "BPM")
  if (bpm !== undefined) {
    if (bpm < BPM_MIN || bpm > BPM_MAX) {
      throw new LibraryError(
        `BPM は ${BPM_MIN}〜${BPM_MAX} で指定してください`,
        400,
      )
    }
    options.bpm = bpm
  }

  const offsetMs = parseOptionalNumber(raw.offsetMs, "小節頭オフセット")
  if (offsetMs !== undefined) {
    options.offsetMs = offsetMs
  }

  if (
    raw.timeSignature !== undefined &&
    raw.timeSignature !== null &&
    raw.timeSignature !== ""
  ) {
    if (
      typeof raw.timeSignature !== "string" ||
      !TIME_SIGNATURE.test(raw.timeSignature.trim())
    ) {
      throw new LibraryError("拍子は 2/4〜7/4 の形式で指定してください", 400)
    }
    options.timeSignature = raw.timeSignature.trim()
  }

  const seed = parseOptionalNumber(raw.seed, "Seed")
  if (seed !== undefined) {
    if (!Number.isInteger(seed)) {
      throw new LibraryError("Seed は整数で指定してください", 400)
    }
    options.seed = seed
  }

  return options
}

function parseOptionalNumber(
  value: unknown,
  label: string,
): number | undefined {
  if (value === undefined || value === null || value === "") return undefined
  const parsed = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(parsed)) {
    throw new LibraryError(`${label} には数値を指定してください`, 400)
  }
  return parsed
}
