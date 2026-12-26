import { constants } from "node:fs"
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import type { Plan } from "@arrange/patterns/plan"
import { InputError } from "@arrange/shape"
import type { Report } from "@arrange/validator/validate"
import {
  type Chart,
  checkOriginal,
  type Master,
  parseChart,
  parseMaster,
} from "@arrange/tools/contract"
import { decodeJson, formatJson, readBytes } from "./json"
import type { Phrase } from "@arrange/tools/phrase"

const AUDIO_FILE = /^audio\.(wav|flac|ogg|mp3)$/
const CHART_FILE = "expert.json"
const MASTER_FILE = "master.json"
const OTHER_CHARTS = ["easy.json", "normal.json"]

export type Song = {
  folder: string
  files: string[]
  master: Master
  chart: Chart
  sha256: Record<string, string>
}

export type Candidate = {
  /** 出力フォルダ名の末尾に付く方式名。A は原本 */
  method: string
  plan: Plan | null
  chart: Chart
  report: Report
  /** 方式ごとの実行条件。そのまま記録に残す */
  conditions?: unknown
}

export type Exported = {
  record: string
  songs: { method: string; folder: string | null }[]
}

export async function loadSong(path: string): Promise<Song> {
  const folder = resolve(path)
  const entries = await readdir(folder).catch(() => {
    throw new InputError(`曲フォルダを開けません: ${path}`)
  })
  const audio = entries.filter((name) => AUDIO_FILE.test(name))
  if (audio.length !== 1) {
    throw new InputError(
      `曲フォルダには audio.wav / flac / ogg / mp3 が 1 つ必要です（${audio.length} 個）`,
    )
  }
  const files = [
    ...audio,
    MASTER_FILE,
    ...OTHER_CHARTS.filter((name) => entries.includes(name)),
    CHART_FILE,
  ]
  const contents = new Map<string, Uint8Array>()
  for (const name of files) {
    contents.set(name, await readBytes(join(folder, name)))
  }
  const master = parseMaster(
    decodeJson(contents.get(MASTER_FILE)!, MASTER_FILE),
  )
  const chart = parseChart(decodeJson(contents.get(CHART_FILE)!, CHART_FILE))
  checkOriginal(chart, master)
  return {
    folder,
    files,
    master,
    chart,
    sha256: Object.fromEntries(
      [...contents].map(([name, bytes]) => [name, sha256(bytes)]),
    ),
  }
}

export async function checkOutput(
  song: Song,
  phrase: Phrase,
  candidates: readonly { method: string; report?: Pick<Report, "ok"> }[],
  output: string,
  name = basename(song.folder),
) {
  checkName(name)
  const root = await realTarget(output)
  const source = await realpath(song.folder)
  if (isWithin(source, root)) {
    throw new InputError("曲フォルダの中には出力できません")
  }

  const title = `${name} ${phrase.bars.join("-")}`
  const results = candidates.map(({ method, report }) => ({
    method,
    folder: report?.ok !== false ? join("songs", `${title} ${method}`) : null,
  }))
  const record = join("records", `${title}.json`)
  const targets = [
    ...results.flatMap(({ folder }) => (folder ? [folder] : [])),
    record,
  ]
  for (const target of targets) {
    if (await exists(join(root, target))) {
      throw new InputError(
        `既にあるため上書きしません: ${join(output, target)}（--name か -o を変えてください）`,
      )
    }
  }

  return { root, record, results }
}

export async function exportComparison(
  song: Song,
  phrase: Phrase,
  candidates: readonly Candidate[],
  {
    output,
    name = basename(song.folder),
    runs,
  }: { output: string; name?: string; runs?: readonly unknown[] },
): Promise<Exported> {
  const { root, record, results } = await checkOutput(
    song,
    phrase,
    candidates,
    output,
    name,
  )
  await mkdir(join(root, "songs"), { recursive: true })
  await mkdir(join(root, "records"), { recursive: true })
  const work = await mkdtemp(join(root, ".work-"))
  const placed: string[] = []
  try {
    for (const [index, { folder }] of results.entries()) {
      if (!folder) continue
      const { method, chart } = candidates[index]!
      const staged = join(work, method)
      await mkdir(staged)
      for (const file of song.files) {
        await copyFile(
          join(song.folder, file),
          join(staged, file),
          constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
        )
        await checkUnchanged(join(staged, file), song.sha256[file]!)
      }
      if (method === "A") continue
      await rm(join(staged, CHART_FILE))
      await writeFile(
        join(staged, CHART_FILE),
        `${JSON.stringify(chart, null, 2)}\n`,
        { flag: "wx" },
      )
    }
    for (const { method, folder } of results) {
      if (!folder) continue
      await rename(join(work, method), join(root, folder))
      placed.push(folder)
    }
    await writeFile(
      join(root, record),
      `${formatJson({
        version: 1,
        source: { sha256: song.sha256 },
        bars: phrase.bars,
        jackGapMs: phrase.jackGapMs,
        ...(runs?.length && { runs }),
        candidates: candidates.map(
          ({ method, plan, conditions, report }, index) => ({
            method,
            folder: results[index]!.folder,
            ...(conditions !== undefined && { conditions }),
            plan,
            report,
          }),
        ),
      })}\n`,
      { flag: "wx" },
    )
  } catch (error) {
    for (const folder of placed) {
      await rm(join(root, folder), { recursive: true, force: true })
    }
    throw error
  } finally {
    await rm(work, { recursive: true, force: true })
  }
  return {
    record: join(output, record),
    songs: results.map(({ method, folder }) => ({
      method,
      folder: folder && join(output, folder),
    })),
  }
}

function checkName(name: string) {
  if (/[\\/\p{Cc}]/u.test(name) || /^[\s.]|\s$/.test(name) || name === "") {
    throw new InputError(
      `出力名「${name}」は使えません。--name で、区切り文字を含まない名前を指定してください`,
    )
  }
}

async function realTarget(path: string): Promise<string> {
  const absolute = resolve(path)
  try {
    return await realpath(absolute)
  } catch {
    return join(await realTarget(dirname(absolute)), basename(absolute))
  }
}

function isWithin(parent: string, path: string) {
  const route = relative(parent, path)
  return route !== ".." && !route.startsWith(`..${sep}`)
}

async function exists(path: string) {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

async function checkUnchanged(path: string, expected: string) {
  if (sha256(await readBytes(path)) !== expected) {
    throw new InputError(
      `読み込んだ後に曲フォルダの ${basename(path)} が変わりました。もう一度実行してください`,
    )
  }
}

const sha256 = (bytes: Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
