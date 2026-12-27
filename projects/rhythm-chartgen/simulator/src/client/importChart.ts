import {
  DIFFICULTIES,
  LANES,
  parseChart,
  type Master,
} from "../shared/contract"
import { createTimeline, sameTiming } from "../shared/timeline"

export function readChart(
  text: string,
  master: Pick<Master, "audio" | "timing">,
) {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error("JSON の構文が正しくありません")
  }
  const chart = parseChart(data)
  if (!DIFFICULTIES.includes(chart.difficulty))
    throw new Error("未対応の難易度です")
  const { audio, timing, notes } = chart
  if (audio?.durationMs !== master.audio.durationMs)
    throw new Error("曲と音源の長さが一致しません")
  if (audio.offsetMs !== master.audio.offsetMs)
    throw new Error("曲とオフセットが一致しません")
  if (
    !Array.isArray(timing?.timeSignature) ||
    timing.timeSignature.length !== 2 ||
    !Array.isArray(timing.tempoMap) ||
    timing.tempoMap.some((change) => !change) ||
    !sameTiming(timing, master.timing)
  )
    throw new Error("曲とテンポ・拍子・PPQ が一致しません")
  if (!Array.isArray(notes)) throw new Error("notes 配列がありません")
  for (const [index, note] of notes.entries()) {
    const label = `${index + 1} 番目のノーツ`
    if (note?.type !== "tap") throw new Error(`${label} は tap ではありません`)
    const { tick, lane, sourceEventIds } = note
    if (
      !Number.isSafeInteger(tick) ||
      tick < 0 ||
      !Number.isInteger(lane) ||
      lane < 0 ||
      lane >= LANES
    )
      throw new Error(`${label} の tick または lane が不正です`)
    if (
      !Array.isArray(sourceEventIds) ||
      !sourceEventIds.length ||
      sourceEventIds.some((id) => typeof id !== "string")
    )
      throw new Error(`${label} の sourceEventIds が不正です`)
    const prev = notes[index - 1]
    if (prev && (tick < prev.tick || (tick === prev.tick && lane <= prev.lane)))
      throw new Error(
        `${label} が重複しているか、tick・lane の昇順ではありません`,
      )
  }
  const timeline = createTimeline(timing, audio.offsetMs)
  if (
    notes.length &&
    (timeline.toMs(notes[0]!.tick) < 0 ||
      timeline.toMs(notes.at(-1)!.tick) >= audio.durationMs)
  )
    throw new Error("音源の範囲外にノーツがあります")
  return chart
}
