import { readdir } from "node:fs/promises"
import { join } from "node:path"
import {
  type Chart,
  DIFFICULTIES,
  parseChart,
  type SongSummary,
} from "../shared/contract"

const AUDIO_FILE = /^audio\.(wav|flac|ogg|mp3)$/
const JSON_FILES = ["master", ...DIFFICULTIES].map((name) => `${name}.json`)

export type Library = ReturnType<typeof createLibrary>

export function createLibrary(root: string) {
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
      noteCounts: Object.fromEntries(
        charts.map(({ difficulty, notes }) => [difficulty, notes.length]),
      ),
    }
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
