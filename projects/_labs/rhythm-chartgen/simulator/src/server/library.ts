import {
  access,
  constants,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  rmdir,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, extname, join, resolve } from "node:path"
import {
  AUDIO_EXTENSIONS,
  type BuildOptions,
  type Chart,
  DIFFICULTIES,
  parseChart,
  type SongSummary,
} from "../shared/contract"
import { type ChartgenRunner, createChartgenRunner } from "./chartgen"

const AUDIO_FILE = /^audio\.(wav|flac|ogg|mp3)$/
const JSON_FILES = ["master", ...DIFFICULTIES].map((name) => `${name}.json`)
const MAX_ID_LENGTH = 80

export const MAX_AUDIO_BYTES = 200 * 1024 * 1024

const MIME_TO_EXT: Record<string, (typeof AUDIO_EXTENSIONS)[number]> = {
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/flac": ".flac",
  "audio/x-flac": ".flac",
  "audio/ogg": ".ogg",
  "application/ogg": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
}

export class LibraryError extends Error {
  readonly status: 400 | 404 | 413 | 500

  constructor(message: string, status: 400 | 404 | 413 | 500) {
    super(message)
    this.name = "LibraryError"
    this.status = status
  }
}

export type ImportAudioInput = {
  file: File
  name?: string
  options?: BuildOptions
}

export type Library = ReturnType<typeof createLibrary>

export function createLibrary(root: string, runner?: ChartgenRunner) {
  let activeRunner = runner
  const getRunner = () => (activeRunner ??= createChartgenRunner())

  return {
    async list(): Promise<SongSummary[]> {
      const songs = await Promise.all((await folders(root)).map(summarize))
      return songs
        .filter((song) => song !== undefined)
        .sort((a, b) => a.id.localeCompare(b.id, "ja"))
    },

    async file(id: string, name: string) {
      if (!AUDIO_FILE.test(name) && !JSON_FILES.includes(name)) return
      // id をそのままパスにつなぐと、`..` で曲のフォルダの外を読めてしまう
      if (!(await folders(root)).includes(id)) return
      const file = Bun.file(join(root, id, name))
      return (await file.exists()) ? file : undefined
    },

    async importAudio({
      file,
      name,
      options,
    }: ImportAudioInput): Promise<SongSummary> {
      if (file.size === 0) {
        throw new LibraryError("空のファイルは取り込めません", 400)
      }
      if (file.size > MAX_AUDIO_BYTES) {
        throw new LibraryError(
          `ファイルサイズが大きすぎます（上限 ${Math.round(MAX_AUDIO_BYTES / (1024 * 1024))} MB）`,
          413,
        )
      }
      const ext = resolveAudioExtension(file.name, file.type)
      if (!ext) {
        throw new LibraryError(
          "対応していない形式です（WAV / FLAC / OGG / MP3 に対応）",
          400,
        )
      }

      const rawName = name?.trim() || stripExtension(file.name)
      const baseId = sanitizeSongId(rawName)
      await assertWritableDir(root, true)

      return await withTempDir(async (work) => {
        const sourcePath = join(work, `source${ext}`)
        const outputDir = join(work, "out")
        await Bun.write(sourcePath, file)
        await getRunner().build(sourcePath, outputDir, options)
        const id = await uniqueSongId(root, baseId)
        await runWrite(() => moveDir(outputDir, resolveSongDir(root, id)))
        const summary = await summarize(id)
        if (!summary) {
          throw new LibraryError("生成された譜面を読み込めませんでした", 500)
        }
        return summary
      })
    },

    async createDemo(name?: string): Promise<SongSummary> {
      const baseId = sanitizeSongId(name?.trim() || "Demo")
      await assertWritableDir(root, true)
      return await withTempDir(async (work) => {
        const wavPath = join(work, "demo.wav")
        const outputDir = join(work, "out")
        await getRunner().demo(wavPath)
        await getRunner().build(wavPath, outputDir)
        const id = await uniqueSongId(root, baseId)
        await runWrite(() => moveDir(outputDir, resolveSongDir(root, id)))
        const summary = await summarize(id)
        if (!summary) {
          throw new LibraryError("デモ曲の譜面を読み込めませんでした", 500)
        }
        return summary
      })
    },

    async rebuild(id: string, options?: BuildOptions): Promise<SongSummary> {
      if (!(await folders(root)).includes(id)) {
        throw new LibraryError("曲が見つかりません", 404)
      }
      const existing = await summarize(id)
      if (!existing) {
        throw new LibraryError("曲が見つかりません", 404)
      }
      const songDir = resolveSongDir(root, id)
      await assertWritableDir(songDir)

      return await withTempDir(async (work) => {
        const outputDir = join(work, "out")
        await getRunner().build(
          join(songDir, existing.audioFile),
          outputDir,
          options,
        )
        const generated = await readdir(outputDir)
        await runWrite(async () => {
          for (const name of JSON_FILES) {
            if (generated.includes(name)) {
              await copyFile(join(outputDir, name), join(songDir, name))
            }
          }
        })
        const summary = await summarize(id)
        if (!summary) {
          throw new LibraryError("再生成された譜面を読み込めませんでした", 500)
        }
        return summary
      })
    },

    async remove(id: string): Promise<boolean> {
      if (!(await folders(root)).includes(id)) return false
      if (!(await summarize(id))) return false
      const songDir = resolveSongDir(root, id)
      await assertWritableDir(root)
      await assertWritableDir(songDir)
      const entries = await readdir(songDir)
      // 曲以外のファイルが混在していても巻き込まないよう、管理対象だけを消す
      await runWrite(async () => {
        for (const entry of entries) {
          if (AUDIO_FILE.test(entry) || JSON_FILES.includes(entry)) {
            await rm(join(songDir, entry), { force: true })
          }
        }
        if ((await readdir(songDir)).length === 0) {
          await rmdir(songDir)
        }
      })
      return true
    },
  }

  async function summarize(id: string): Promise<SongSummary | undefined> {
    const files = await readdir(join(root, id))
    const audioFile = files.find((file) => AUDIO_FILE.test(file))
    const charts: Chart[] = []
    for (const difficulty of DIFFICULTIES) {
      if (!files.includes(`${difficulty}.json`)) continue
      try {
        const file = Bun.file(join(root, id, `${difficulty}.json`))
        charts.push(parseChart(await file.json()))
      } catch (error) {
        console.warn(`${id}/${difficulty}.json を読み飛ばします:`, error)
      }
    }
    const [first] = charts
    if (!audioFile || !first) return
    return {
      id,
      audioFile,
      durationMs: first.audio.durationMs,
      bpm: first.timing.tempoMap[0]!.bpm,
      seed: first.generation?.settings?.seed,
      noteCounts: Object.fromEntries(
        charts.map(({ difficulty, notes }) => [difficulty, notes.length]),
      ),
    }
  }
}

export function sanitizeSongId(raw: string): string {
  const cleaned = raw
    .normalize("NFC")
    .replace(/[\\/\0\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+/, "")
    .trim()
    .slice(0, MAX_ID_LENGTH)
    .replace(/^[\s.]+/, "")
    .trim()
  if (!cleaned || cleaned === "." || cleaned === "..") return "Untitled"
  return cleaned
}

function resolveSongDir(root: string, id: string): string {
  if (!id || id.startsWith(".") || id === "." || id === "..") {
    throw new LibraryError("不正な曲名です", 400)
  }
  const base = resolve(root)
  const target = resolve(base, id)
  if (dirname(target) !== base || basename(target) !== id) {
    throw new LibraryError("不正な曲名です", 400)
  }
  return target
}

function stripExtension(filename: string): string {
  const ext = extname(filename)
  return ext ? filename.slice(0, -ext.length) : filename
}

function resolveAudioExtension(
  filename: string,
  mimeType: string,
): (typeof AUDIO_EXTENSIONS)[number] | undefined {
  const ext = extname(filename).toLowerCase()
  if ((AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
    return ext as (typeof AUDIO_EXTENSIONS)[number]
  }
  const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? ""
  return MIME_TO_EXT[normalizedMime]
}

async function uniqueSongId(root: string, base: string): Promise<string> {
  const existing = new Set(await folders(root))
  if (!existing.has(base)) return base
  for (let index = 2; index < 10_000; index++) {
    const candidate = `${base} (${index})`
    if (!existing.has(candidate)) return candidate
  }
  return `${base} (${Date.now()})`
}

export function toWriteError(error: unknown): LibraryError | undefined {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === "EROFS") {
    return new LibraryError(
      "保存先（SONGS_DIR）が読み取り専用のため保存できません。書き込み可能なボリュームをマウントするか、SONGS_DIR の設定を確認してください。",
      500,
    )
  }
  if (code === "EACCES" || code === "EPERM") {
    return new LibraryError(
      "保存先（SONGS_DIR）への書き込み権限がありません。書き込み可能な権限を設定してください。",
      500,
    )
  }
  return undefined
}

async function assertWritableDir(dir: string, create = false): Promise<void> {
  await runWrite(async () => {
    if (create) await mkdir(dir, { recursive: true })
    await access(dir, constants.W_OK)
  })
}

async function runWrite<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    throw toWriteError(error) ?? error
  }
}

async function moveDir(from: string, to: string): Promise<void> {
  try {
    await rename(from, to)
  } catch (error) {
    // コンテナ環境では /tmp と SONGS_DIR が別マウントで rename が EXDEV になる
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
    await cp(from, to, { recursive: true })
    await rm(from, { recursive: true, force: true })
  }
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "rhythm-chartgen-"))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function folders(root: string) {
  try {
    const entries = await readdir(root, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
}
