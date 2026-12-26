import type { Library } from "./library"
import type { Pair } from "../shared/pair"

export async function loadPairs(
  library: Library,
  data: unknown,
): Promise<Pair[]> {
  const songs = new Map((await library.list()).map((song) => [song.id, song]))
  if (!Array.isArray(data) || !data.length)
    throw new Error("比較ペアがありません")
  const pairs: Pair[] = []
  const used = new Set<string>()
  for (const item of data) {
    const left = songs.get(item?.left)
    const right = songs.get(item?.right)
    const bars = item?.bars
    if (
      !left ||
      !right ||
      !Array.isArray(bars) ||
      bars.length !== 2 ||
      !bars.every(Number.isSafeInteger) ||
      bars[0] < 1 ||
      bars[1] < bars[0]
    )
      throw new Error("比較ペアの指定が不正です")
    let hash: string | undefined
    for (const song of [left, right]) {
      if (
        !/^\d+-\d+$/.test(song.id) ||
        used.has(song.id) ||
        song.noteCounts.expert === undefined
      )
        throw new Error("候補番号または EXPERT を確認してください")
      used.add(song.id)
      const audio = await library.file(song.id, song.audioFile)
      if (!audio) throw new Error("音源がありません")
      const digest = new Bun.CryptoHasher("sha256")
        .update(await audio.bytes())
        .digest("hex")
      if (hash && hash !== digest) throw new Error("比較する音源が一致しません")
      hash = digest
    }
    pairs.push({ left, right, bars: [bars[0], bars[1]] })
  }
  return pairs
}
