import { isDeepStrictEqual } from "node:util"
import { KEYS } from "../keys"
import {
  array,
  InputError,
  integer,
  number,
  object,
  oneOf,
  pair,
  text,
} from "../shape"

export const CONTRACT_VERSION = 1

export type Timing = {
  ppq: number
  tempoMap: { tick: number; bpm: number }[]
  timeSignature: [beats: number, unit: number]
}

type Source = {
  version: typeof CONTRACT_VERSION
  audio: { durationMs: number; offsetMs: number }
  timing: Timing
}

export type Bands = { low: number; mid: number; high: number }

export type MasterEvent = {
  id: string
  tick: number
  strength: number
  importance: number
  bands: Bands
}

export type Master = Source & { events: MasterEvent[] }

export type Note = {
  tick: number
  lane: number
  type: "tap"
  sourceEventIds: string[]
}

export type Chart = Source & {
  difficulty: "expert"
  laneCount: number
  notes: Note[]
  generation: { settings: { jackGapMs: number } }
}

const ratio = number({ min: 0, max: 1 })
const tick = integer({ min: 0 })

const source = {
  version: oneOf(CONTRACT_VERSION),
  audio: object({ durationMs: number({ above: 0 }), offsetMs: number() }),
  timing: object({
    ppq: integer({ min: 1 }),
    tempoMap: array(object({ tick, bpm: number({ above: 0 }) }), 1),
    timeSignature: pair(integer({ min: 1 })),
  }),
}

const masterShape = object({
  ...source,
  events: array(
    object({
      id: text,
      tick,
      strength: ratio,
      importance: ratio,
      bands: object({ low: ratio, mid: ratio, high: ratio }),
    }),
  ),
})

const chartShape = object({
  ...source,
  difficulty: oneOf("expert"),
  laneCount: oneOf(KEYS.length),
  notes: array(
    object({
      tick,
      lane: integer(),
      type: oneOf("tap"),
      sourceEventIds: array(text, 1),
    }),
  ),
  generation: object({
    settings: object({ jackGapMs: number({ above: 0 }) }),
  }),
})

export function parseMaster(data: unknown, path = "master.json"): Master {
  masterShape(data, path)
  const master = data as Master
  checkTempoMap(master.timing, path)
  if (new Set(master.events.map(({ id }) => id)).size < master.events.length) {
    throw new InputError(`${path}: events の id が重複しています`)
  }
  return master
}

/** レーンの範囲や重複は、候補の違反として位置を返せるようにここでは調べない */
export function parseChart(data: unknown, path = "expert.json"): Chart {
  chartShape(data, path)
  const chart = data as Chart
  checkTempoMap(chart.timing, path)
  return chart
}

export function checkOriginal(chart: Chart, master: Master) {
  if (
    !isDeepStrictEqual(chart.timing, master.timing) ||
    !isDeepStrictEqual(chart.audio, master.audio)
  ) {
    throw new InputError(
      "元譜面: master.json と audio / timing が一致しません。同じ解析から作った組を指定してください",
    )
  }
  const known = new Set(master.events.map(({ id }) => id))
  for (const [index, { tick, lane, sourceEventIds }] of chart.notes.entries()) {
    const path = `元譜面: notes[${index}]（tick ${tick}）`
    if (lane < 0 || lane >= chart.laneCount) {
      throw new InputError(`${path} のレーン ${lane} が範囲外です`)
    }
    const next = chart.notes[index + 1]
    if (next && compareNotes({ tick, lane }, next) >= 0) {
      throw new InputError(
        `${path} の次のノーツが、tick・lane の昇順でないか重複しています`,
      )
    }
    const unknown = sourceEventIds.find((id) => !known.has(id))
    if (unknown !== undefined) {
      throw new InputError(
        `${path} が master.json にないイベント ${unknown} を参照しています`,
      )
    }
  }
}

export function compareNotes(
  a: Pick<Note, "tick" | "lane">,
  b: Pick<Note, "tick" | "lane">,
) {
  return a.tick - b.tick || a.lane - b.lane
}

export function groupByTick(notes: readonly Note[]): Map<number, Note[]> {
  return Map.groupBy(notes, ({ tick }) => tick)
}

function checkTempoMap({ tempoMap }: Timing, path: string) {
  if (tempoMap[0]!.tick !== 0) {
    throw new InputError(`${path}: tempoMap は tick 0 から始めてください`)
  }
  if (
    tempoMap.some(
      ({ tick }, index) => tick <= (tempoMap[index - 1]?.tick ?? -1),
    )
  ) {
    throw new InputError(`${path}: tempoMap は tick の昇順に並べてください`)
  }
}
