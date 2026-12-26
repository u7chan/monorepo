import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { rollCandidate } from "@arrange/roll"
import { extractPhrase } from "@arrange/tools/phrase"
import { exportComparison, loadSong } from "./tools/song"

const comparisons = [
  ["JK+D", "DF+K"],
  ["JK", "DF"],
  ["JK+D", "JK"],
  ["DF+K", "DF"],
  ["DJ", "FK"],
  ["DK", "JK"],
] as const

async function demoHands() {
  const song = await loadSong("../../rhythm-chartgen/songs/Demo")
  const phrase = extractPhrase(song, [5, 8])
  const keys = [...new Set(comparisons.flat())]
  const candidates = keys.map((pair) => ({
    ...rollCandidate(song, phrase, "8:3", pair),
    method: "F-" + pair,
  }))
  await mkdir("out", { recursive: true })
  const root = await mkdtemp("out/hands-")
  try {
    const { songs } = await exportComparison(song, phrase, candidates, {
      output: join(root, "source"),
    })
    const labels: Record<string, string> = {}
    const pairs = []
    await mkdir(join(root, "songs"))
    for (const [i, row] of comparisons.entries()) {
      const left = `${i + 1}-1`,
        right = `${i + 1}-2`
      labels[left] = row[0]
      labels[right] = row[1]
      pairs.push({ left, right, bars: phrase.bars })
    }
    for (const [id, pair] of Object.entries(labels)) {
      const source = songs.find((s) => s.method === "F-" + pair)
      if (!source?.folder) throw new Error("試遊用の譜面がありません")
      await cp(source.folder, join(root, "songs", id), { recursive: true })
    }
    await writeFile(join(root, "pairs.json"), JSON.stringify(pairs))
    await writeFile(join(root, "key.json"), JSON.stringify(labels))
    return root
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}
if (import.meta.main) console.log(await demoHands())
