import { chordName, KEYS } from "../keys"
import { InputError } from "../shape"
import {
  type Bands,
  type Chart,
  groupByTick,
  type Master,
  type Note,
} from "./contract"
import { createTimeline, type Position } from "./timeline"

const BAR_COUNT = { min: 4, max: 8 }

export type BarRange = [first: number, last: number]

export type Slot = Position & {
  /** 計画で打鍵位置を指す番号。0 始まり */
  index: number
  /** 区間の先頭からの tick */
  offsetTicks: number
  /** 区間外も含めた、直前の打鍵位置からの実時間 */
  gapMs: number | null
  noteCount: number
  lanes: number[]
  keys: string
  sourceEventIds: string[]
  strength: number
  importance: number
  bands: Bands
}

export type Neighbor = Position & {
  lane: number
  key: string
  /** 区間の端の打鍵位置との実時間 */
  gapMs: number
}

export type Phrase = {
  version: 1
  bars: BarRange
  ppq: number
  timeSignature: [beats: number, unit: number]
  start: Position
  /** 区間に含まない終端 */
  end: Position
  tempo: (Position & { bpm: number })[]
  jackGapMs: number
  slots: Slot[]
  /** レーンごとの、区間の直前と直後の打鍵。ない鍵は null */
  before: (Neighbor | null)[]
  after: (Neighbor | null)[]
}

export function extractPhrase(
  { master, chart }: { master: Master; chart: Chart },
  bars: BarRange,
): Phrase {
  const timeline = createTimeline(chart)
  const [first, last] = bars
  const count = last - first + 1
  if (first < 1 || count < BAR_COUNT.min || count > BAR_COUNT.max) {
    throw new InputError(
      `区間は ${BAR_COUNT.min}〜${BAR_COUNT.max} 小節で指定してください（${first}-${last}）`,
    )
  }
  const start = timeline.locate((first - 1) * timeline.ticksPerBar)
  const end = timeline.locate(last * timeline.ticksPerBar)
  if (
    timeline.toMs((last - 1) * timeline.ticksPerBar) >= chart.audio.durationMs
  ) {
    throw new InputError(`${last} 小節は曲の終わりより後ろです`)
  }

  const isInside = ({ tick }: Note) => start.tick <= tick && tick < end.tick
  const inside = groupByTick(chart.notes.filter(isInside))
  if (inside.size === 0) {
    throw new InputError(`${first}-${last} 小節に打鍵がありません`)
  }
  const earlier = chart.notes.filter(({ tick }) => tick < start.tick)
  const later = chart.notes.filter(({ tick }) => tick >= end.tick)

  const events = new Map(master.events.map((event) => [event.id, event]))
  let previousTick = earlier.at(-1)?.tick
  const slots = [...inside].map(([tick, notes], index): Slot => {
    const position = timeline.locate(tick)
    const gapMs =
      previousTick === undefined
        ? null
        : position.timeMs - timeline.toMs(previousTick)
    previousTick = tick
    const lanes = notes.map(({ lane }) => lane)
    const sourceEventIds = [
      ...new Set(notes.flatMap((note) => note.sourceEventIds)),
    ]
    const sources = sourceEventIds.map((id) => events.get(id)!)
    const strongest = (pick: (event: (typeof sources)[number]) => number) =>
      Math.max(...sources.map(pick))
    return {
      index,
      ...position,
      offsetTicks: tick - start.tick,
      gapMs,
      noteCount: notes.length,
      lanes,
      keys: chordName(lanes),
      sourceEventIds,
      strength: strongest(({ strength }) => strength),
      importance: strongest(({ importance }) => importance),
      bands: {
        low: strongest(({ bands }) => bands.low),
        mid: strongest(({ bands }) => bands.mid),
        high: strongest(({ bands }) => bands.high),
      },
    }
  })

  const neighbor = (note: Note | undefined, edge: Slot): Neighbor | null => {
    if (!note) return null
    const position = timeline.locate(note.tick)
    return {
      ...position,
      lane: note.lane,
      key: chordName([note.lane]),
      gapMs: Math.abs(position.timeMs - edge.timeMs),
    }
  }
  const lanes = KEYS.keys().toArray()
  const { tempoMap } = chart.timing
  return {
    version: 1,
    bars,
    ppq: chart.timing.ppq,
    timeSignature: chart.timing.timeSignature,
    start,
    end,
    tempo: tempoMap
      .filter(
        ({ tick }, index) =>
          tick < end.tick &&
          (tempoMap[index + 1]?.tick ?? Infinity) > start.tick,
      )
      .map(({ tick, bpm }) => ({
        ...timeline.locate(Math.max(tick, start.tick)),
        bpm,
      })),
    jackGapMs: chart.generation.settings.jackGapMs,
    slots,
    before: lanes.map((lane) =>
      neighbor(
        earlier.findLast((note) => note.lane === lane),
        slots[0]!,
      ),
    ),
    after: lanes.map((lane) =>
      neighbor(
        later.find((note) => note.lane === lane),
        slots.at(-1)!,
      ),
    ),
  }
}
