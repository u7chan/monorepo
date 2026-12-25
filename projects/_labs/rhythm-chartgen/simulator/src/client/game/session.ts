import type { Chart } from "../../shared/contract"
import { createTimeline } from "../../shared/timeline"

export type Judgement = "perfect" | "great" | "good" | "miss"

/** 判定の幅（ms）。前後それぞれこの範囲に入れば、その判定になる。 */
export const WINDOWS = { perfect: 40, great: 80, good: 120 } as const
const WEIGHTS: Record<Judgement, number> = {
  perfect: 1,
  great: 0.7,
  good: 0.4,
  miss: 0,
}

export const PENDING = 0
export const HIT = 1
export const MISSED = 2
/** 途中から再生・再開したときに、始まる前に過ぎていたノーツ。成績に含めない。 */
export const SKIPPED = 3

export type Track = { times: Float64Array; lanes: Uint8Array; ticks: number[] }

export type Tally = {
  counts: Record<Judgement, number>
  combo: number
  maxCombo: number
  fast: number
  slow: number
  errorSum: number
}

export type JudgeEvent = {
  lane: number
  judgement: Judgement
  /** 押した時刻 − ノーツの時刻。負なら早い */
  error: number
}

export function createTrack({ timing, audio, notes }: Chart): Track {
  const timeline = createTimeline(timing, audio.offsetMs)
  return {
    times: Float64Array.from(notes, ({ tick }) => timeline.toMs(tick)),
    lanes: Uint8Array.from(notes, ({ lane }) => lane),
    ticks: notes.map(({ tick }) => tick),
  }
}

export function lowerBound(values: Float64Array, target: number) {
  let low = 0
  let high = values.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (values[middle]! < target) low = middle + 1
    else high = middle
  }
  return low
}

export function judge(error: number): Judgement | undefined {
  const distance = Math.abs(error)
  if (distance <= WINDOWS.perfect) return "perfect"
  if (distance <= WINDOWS.great) return "great"
  if (distance <= WINDOWS.good) return "good"
}

/** 判定が終わったノーツに対する達成率（0〜1）。 */
export function accuracy({ counts }: Tally) {
  const total = counts.perfect + counts.great + counts.good + counts.miss
  if (total === 0) return
  const earned =
    counts.perfect * WEIGHTS.perfect +
    counts.great * WEIGHTS.great +
    counts.good * WEIGHTS.good
  return earned / total
}

export class Session {
  readonly states: Uint8Array
  tally = emptyTally()
  #cursor = 0

  constructor(
    readonly track: Track,
    readonly auto: boolean,
    readonly onJudge: (event: JudgeEvent) => void,
  ) {
    this.states = new Uint8Array(track.times.length)
  }

  /** 手動では成績を 0 から数え直し、自動演奏ではその位置まで叩き終えた成績にする。 */
  seek(position: number) {
    this.#cursor = lowerBound(this.track.times, position)
    this.states.fill(this.auto ? HIT : SKIPPED, 0, this.#cursor)
    this.states.fill(PENDING, this.#cursor)
    this.tally = emptyTally()
    if (this.auto) {
      this.tally.counts.perfect = this.#cursor
      this.tally.combo = this.tally.maxCombo = this.#cursor
    }
  }

  /** 成績を保ったまま、position より前のノーツをもう叩けないようにする。 */
  closeBefore(position: number) {
    const { times, lanes } = this.track
    while (this.#cursor < times.length && times[this.#cursor]! < position) {
      const index = this.#cursor++
      if (this.states[index] !== PENDING) continue
      this.states[index] = this.auto ? HIT : SKIPPED
      if (this.auto) this.#record(lanes[index]!, "perfect", 0)
    }
  }

  advance(position: number) {
    const { times, lanes } = this.track
    const passed = (time: number) =>
      this.auto ? time <= position : time < position - WINDOWS.good
    while (this.#cursor < times.length && passed(times[this.#cursor]!)) {
      const index = this.#cursor++
      if (this.states[index] !== PENDING) continue
      this.states[index] = this.auto ? HIT : MISSED
      this.#record(lanes[index]!, this.auto ? "perfect" : "miss", 0)
    }
  }

  press(lane: number, position: number) {
    if (this.auto) return
    const { times, lanes } = this.track
    for (let i = this.#cursor; i < times.length; i++) {
      const error = position - times[i]!
      if (error < -WINDOWS.good) return
      if (lanes[i] !== lane || this.states[i] !== PENDING) continue
      const judgement = judge(error)
      if (!judgement) continue
      this.states[i] = HIT
      this.#record(lane, judgement, error)
      return
    }
  }

  #record(lane: number, judgement: Judgement, error: number) {
    const { tally } = this
    tally.counts[judgement]++
    tally.combo = judgement === "miss" ? 0 : tally.combo + 1
    tally.maxCombo = Math.max(tally.maxCombo, tally.combo)
    if (judgement !== "miss" && !this.auto) {
      tally.errorSum += error
      if (error < 0) tally.fast++
      else if (error > 0) tally.slow++
    }
    this.onJudge({ lane, judgement, error })
  }
}

function emptyTally(): Tally {
  return {
    counts: { perfect: 0, great: 0, good: 0, miss: 0 },
    combo: 0,
    maxCombo: 0,
    fast: 0,
    slow: 0,
    errorSum: 0,
  }
}
