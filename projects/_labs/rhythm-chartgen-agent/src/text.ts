import { HANDS, KEYS } from "@arrange/keys"
import type { Neighbor, Phrase } from "@arrange/tools/phrase"
import type { Position } from "@arrange/tools/timeline"
import type { Load } from "@arrange/validator/load"
import type { Place, Report } from "@arrange/validator/validate"

const HAND_LABELS = { left: "左手", right: "右手" }

const ms = (value: number | null) =>
  value === null ? "-" : `${value.toFixed(1)} ms`

const seconds = ({ timeMs }: Position) => `${(timeMs / 1_000).toFixed(3)} 秒`

const at = (position: Position) => `${position.bar} 小節 ${position.beat} 拍`

const placeOf = (place: Place) =>
  `${place.slot === null ? "区間外" : `#${place.slot}`}（${at(place)}、${seconds(place)}）`

export function describePhrase(phrase: Phrase): string {
  const { bars, start, end, tempo, slots, before, after } = phrase
  const edge = (label: string, neighbors: (Neighbor | null)[]) =>
    `${label}: ${KEYS.map((key, lane) => `${key} ${ms(neighbors[lane]?.gapMs ?? null)}`).join(" / ")}`
  const header =
    "  # 小節 拍      秒        間隔     打鍵  強度  重要  低   中   高"
  const rows = slots.map((slot) =>
    [
      String(slot.index).padStart(3),
      String(slot.bar).padStart(4),
      String(slot.beat).padEnd(6),
      (slot.timeMs / 1_000).toFixed(3).padStart(8),
      ms(slot.gapMs).padStart(10),
      slot.keys.padEnd(5),
      slot.strength.toFixed(2),
      slot.importance.toFixed(2),
      slot.bands.low.toFixed(2),
      slot.bands.mid.toFixed(2),
      slot.bands.high.toFixed(2),
    ].join(" "),
  )
  return [
    `${bars.join("〜")} 小節（${seconds(start)}〜${seconds(end)}）`,
    `BPM: ${tempo.map(({ bpm, ...position }) => `${bpm}（${at(position)}から）`).join(" → ")}`,
    `同じ鍵の最短間隔: ${ms(phrase.jackGapMs)}`,
    edge("直前の打鍵から #0 まで", before),
    header,
    ...rows,
    edge(`#${slots.length - 1} から直後の打鍵まで`, after),
  ].join("\n")
}

export function describeReport(method: string, report: Report): string {
  const { ok, violations, existing, existingOutside, changedSlots } = report
  const resolved = existing.filter((issue) => issue.resolved).length
  return [
    `[${method}] ${ok ? "合格" : `不合格（違反 ${violations.length} 件）`} / 元譜面から変わった打鍵位置 ${changedSlots} か所`,
    ...violations.map(({ code, message, at, from, gapMs, limitMs }) =>
      [
        `  違反 ${code}: ${message}`,
        at && placeOf(at),
        from && `前の打鍵 ${placeOf(from)}`,
        gapMs !== undefined &&
          limitMs !== undefined &&
          `実測 ${ms(gapMs)} / 下限 ${ms(limitMs)}`,
      ]
        .filter(Boolean)
        .join("  "),
    ),
    ...(existing.length + existingOutside > 0
      ? [
          `  元譜面の短い同鍵間隔: 区間 ${existing.length} 件（うち解消 ${resolved} 件）、区間外 ${existingOutside} 件`,
        ]
      : []),
    ...describeLoad(report.load.candidate),
  ].join("\n")
}

function describeLoad({ hands, keys }: Load): string[] {
  const handLines = HANDS.map((hand) => {
    const load = hands[hand]
    if (!load) return `  ${HAND_LABELS[hand]}: 0 打`
    const { hits, from, durationMs, shortestGapMs } = load.longestRun
    return `  ${HAND_LABELS[hand]}: ${load.notes} 打、片手同時押し ${load.chords} か所、最長の連続 ${hits} 打（${at(from)}から ${ms(durationMs)}、最短 ${ms(shortestGapMs)}）`
  })
  const keyLine = KEYS.map((key) => {
    const load = keys[key]
    if (!load) return `${key} 0 打`
    return `${key} ${load.notes} 打・反復 ${load.longestRepeat.hits}・最短 ${ms(load.shortestGapMs)}`
  }).join(" / ")
  return [...handLines, `  鍵: ${keyLine}`]
}
