import { type Hand, handOf, HANDS, type Key, KEYS, laneOf } from "../keys"
import { type Chart, groupByTick } from "../tools/contract"
import type { Phrase } from "../tools/phrase"
import { createTimeline, type Position } from "../tools/timeline"
import { sameKeyPairs } from "./gaps"

export type Run = {
  hits: number
  from: Position
  to: Position
  durationMs: number
  /** 連なりの中でいちばん短い打鍵間隔。1 打だけなら null */
  shortestGapMs: number | null
}

export type HandLoad = {
  notes: number
  /** 片手で 2 つ以上を同時に押す打鍵位置の数 */
  chords: number
  /** 別の手だけの打鍵を挟まずに続いた、いちばん長い連なり */
  longestRun: Run
}

export type KeyLoad = {
  notes: number
  /** 別の鍵だけの打鍵を挟まずに続いた、いちばん長い連なり */
  longestRepeat: Run
  /** 間に別の鍵が入る場合も含む */
  shortestGapMs: number | null
}

export type Load = {
  hands: Partial<Record<Hand, HandLoad>>
  keys: Partial<Record<Key, KeyLoad>>
}

/** 個数は区間内だけを数え、連なりと間隔は区間の前後に続く分も含める */
export function measureLoad(chart: Chart, phrase: Phrase): Load {
  const timeline = createTimeline(chart)
  const [start, end] = [phrase.start.tick, phrase.end.tick]
  const chords = [...groupByTick(chart.notes)]
    .map(([tick, notes]) => ({ tick, lanes: notes.map(({ lane }) => lane) }))
    .toSorted((a, b) => a.tick - b.tick)
  const inside = chords.filter(({ tick }) => start <= tick && tick < end)
  const pairs = sameKeyPairs(chart.notes, timeline.toMs).filter(
    ({ fromTick, toTick }) => toTick >= start && fromTick < end,
  )

  const count = (uses: (lane: number) => boolean) =>
    inside.map(({ lanes }) => lanes.filter(uses).length)
  const sum = (counts: number[]) => counts.reduce((a, b) => a + b, 0)

  function longest(uses: (lane: number) => boolean): Run {
    const runs: number[][] = [[]]
    for (const { tick, lanes } of chords) {
      if (lanes.some(uses)) runs.at(-1)!.push(tick)
      else runs.push([])
    }
    const ticks = runs
      .filter((run) => run.some((tick) => start <= tick && tick < end))
      .reduce((best, run) => (run.length > best.length ? run : best))
    const times = ticks.map(timeline.toMs)
    const gaps = times.slice(1).map((time, index) => time - times[index]!)
    return {
      hits: ticks.length,
      from: timeline.locate(ticks[0]!),
      to: timeline.locate(ticks.at(-1)!),
      durationMs: times.at(-1)! - times[0]!,
      shortestGapMs: gaps.length > 0 ? Math.min(...gaps) : null,
    }
  }

  const load: Load = { hands: {}, keys: {} }
  for (const hand of HANDS) {
    const uses = (lane: number) => handOf(lane) === hand
    const counts = count(uses)
    if (sum(counts) === 0) continue
    load.hands[hand] = {
      notes: sum(counts),
      chords: counts.filter((notes) => notes > 1).length,
      longestRun: longest(uses),
    }
  }
  for (const key of KEYS) {
    const uses = (lane: number) => lane === laneOf(key)
    const notes = sum(count(uses))
    if (notes === 0) continue
    const gaps = pairs
      .filter(({ lane }) => uses(lane))
      .map(({ gapMs }) => gapMs)
    load.keys[key] = {
      notes,
      longestRepeat: longest(uses),
      shortestGapMs: gaps.length > 0 ? Math.min(...gaps) : null,
    }
  }
  return load
}
