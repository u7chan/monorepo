import { rollCandidate } from "@arrange/roll"
import { randomInt } from "node:crypto"
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { parsePlan } from "@arrange/patterns/plan"
import { array, InputError, integer, object, oneOf, pair } from "@arrange/shape"
import { evaluatePlan } from "@arrange/tools/evaluate"
import { formatJson, readJson } from "./tools/json"
import {
  type BarRange,
  type Phrase,
  extractPhrase,
} from "@arrange/tools/phrase"
import { loadSong } from "./tools/song"

const methods = ["A", "B", "C", "D", "E"] as const
type Entry = {
  method: (typeof methods)[number] | "F" | "R" | "G"
  conditions?: { start?: unknown; keys?: unknown }
  folder: string | null
  plan: unknown
}
type RecordData = {
  bars: BarRange
  candidates: Entry[]
  source: { sha256: unknown }
}

function shuffled<T>(items: T[]) {
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[result[i], result[j]] = [result[j]!, result[i]!]
  }
  return result
}

async function prepare(path: string, root: string, group: number) {
  const data = await readJson(path)
  object({
    version: oneOf(1),
    bars: pair(integer({ min: 1 })),
    candidates: array(object({ method: oneOf(...methods, "F", "R", "G") }), 1),
    source: object({}),
  })(data, path)
  const { bars, candidates, source } = data as RecordData
  const title = basename(path, ".json")
  const songs = join(dirname(path), "..", "songs")
  const original = await loadSong(join(songs, title + " A"))
  const phrase = extractPhrase(original, bars)
  if (
    !isDeepStrictEqual(original.sha256, source.sha256) ||
    !candidates.some((c) => c.method === "A" && c.folder) ||
    new Set(candidates.map((c) => c.method)).size !== candidates.length
  ) {
    throw new InputError("原本または候補一覧が記録と一致しません")
  }

  const available = new Map(
    candidates.filter((c) => c.folder !== null).map((c) => [c.method, c]),
  )
  const comparisons: [Entry["method"], Entry["method"]][] = candidates.some(
    (c) => c.method === "R",
  )
    ? [
        ["A", "B"],
        ["B", "R"],
        ["B", "G"],
        ["R", "G"],
      ]
    : available.has("F")
      ? [
          ["A", "B"],
          ["A", "F"],
          ["B", "F"],
        ]
      : methods.slice(1).map((method, i) => [methods[i]!, method])
  const pairs = shuffled(
    comparisons.flatMap(([left, method]) => {
      const first = available.get(left)
      const second = available.get(method)
      return first && second ? [shuffled([first, second])] : []
    }),
  )
  // 同じ番号を複数行で使うと、比較関係から中央の方式を特定できる。
  const labels = new Map<string, string>()
  const rows: string[][] = []
  for (const pair of pairs) {
    const numbers: string[] = []
    for (const { method, folder, plan, conditions } of pair) {
      const name = title + " " + method
      if (folder !== join("songs", name))
        throw new InputError("候補の保存先が不正です")
      const label = group + "-" + (labels.size + 1)
      labels.set(label, method)
      numbers.push(label)
      const dest = join(root, "songs", label)
      await mkdir(dest)
      for (const file of original.files)
        await copyFile(join(songs, name, file), join(dest, file))
      const copy = await loadSong(dest)
      const roll =
        method === "F"
          ? rollCandidate(original, phrase, conditions?.start, conditions?.keys)
          : null
      const evaluation =
        method === "A"
          ? null
          : (roll ?? evaluatePlan(original.chart, phrase, parsePlan(plan)))
      if (
        (roll &&
          !isDeepStrictEqual(
            conditions,
            JSON.parse(formatJson(roll.conditions)),
          )) ||
        evaluation?.report.ok === false ||
        !isDeepStrictEqual(copy.chart, evaluation?.chart ?? original.chart) ||
        !isDeepStrictEqual(
          { ...copy.sha256, "expert.json": original.sha256["expert.json"] },
          original.sha256,
        )
      ) {
        throw new InputError("候補が記録と一致しません: " + name)
      }
    }
    rows.push(numbers)
  }
  return {
    sheet: makeSheet(
      group,
      phrase,
      rows.map((pair) => pair.join(" / ")),
    ),
    pairs: rows.map(([left, right]) => ({ left, right, bars })),
    key: { path, labels: Object.fromEntries(labels) },
  }
}

function makeSheet(group: number, phrase: Phrase, pairs: string[]) {
  const { bars } = phrase
  const rows = pairs
    .map((pair) => "| " + pair + " | | | | | | | | |")
    .join("\n")
  return [
    "## " + group + " 組　" + bars.join("〜") + " 小節",
    "",
    "前後を含めて " +
      (phrase.start.timeMs / 1000).toFixed(3) +
      " 秒の前から " +
      (phrase.end.timeMs / 1000).toFixed(3) +
      " 秒の後まで再生。",
    "",
    "| 比較順 | 総合 | 楽しさ | 音との一致 | 覚えやすさ | 入りと抜け | 片手負荷 | 難易度の安定性 | 修正位置と理由 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    rows || "比較可能な組なし",
  ].join("\n")
}

export async function blind(paths: string[], output = "out") {
  if (!paths.length)
    throw new InputError("compare の記録 JSON を指定してください")
  await mkdir(output, { recursive: true })
  const root = await mkdtemp(join(output, "trial-"))
  try {
    await mkdir(join(root, "songs"))
    const results = []
    for (const [i, path] of paths.entries())
      results.push(await prepare(path, root, i + 1))
    await writeFile(
      join(root, "key.json"),
      JSON.stringify(
        results.map((r) => r.key),
        null,
        2,
      ),
    )
    await writeFile(
      join(root, "pairs.json"),
      JSON.stringify(results.flatMap((result) => result.pairs)),
    )
    const header =
      "# 試遊メモ\n\n4鍵 EXPERT、手動、等速。HS ___、判定調整 ___ ms、開始・終了秒（組ごと）___。\n\n各欄は好む候補番号か「差なし」。悪化は候補番号と小節・拍、理由を末尾に記入。"
    await writeFile(
      join(root, "notes.md"),
      [header, ...results.map((r) => r.sheet)].join("\n\n") + "\n",
    )
    return root
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

if (import.meta.main) console.log(await blind(process.argv.slice(2)))
