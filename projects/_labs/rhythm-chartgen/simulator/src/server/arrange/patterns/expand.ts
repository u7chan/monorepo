import { type Key, KEYS, laneOf } from "../keys"
import type { Phrase, Slot } from "../tools/phrase"
import type { Placement } from "../tools/placement"
import { isShort } from "../validator/gaps"
import {
  type Direction,
  parseLanes,
  type Pattern,
  type Plan,
  type Segment,
} from "./plan"

export type LastStruckMs = readonly number[]

const LAST = KEYS.length - 1

/** 左右を交互に打ちながら、各手の指も交互に替える並び */
const ALTERNATE_CYCLE: readonly Key[] = ["D", "J", "F", "K"]

/** 主音と同時に押すキーの優先順。反対の手を先にし、左右反転しても同じ選び方になる */
const COMPANIONS: Record<Key, readonly Key[]> = {
  D: ["K", "J", "F"],
  F: ["K", "J", "D"],
  J: ["D", "F", "K"],
  K: ["D", "F", "J"],
}

export function expandPlan(phrase: Phrase, plan: Plan): Placement {
  const segmentAt = new Map(
    plan.segments.map((segment) => [segment.slots[0], segment]),
  )
  const placement: Placement = []
  let struck = struckBefore(phrase)
  while (placement.length < phrase.slots.length) {
    const index = placement.length
    const segment = segmentAt.get(index) ?? {
      pattern: "keep",
      slots: [index, index],
    }
    const lanes = expandSegment(phrase, segment, struck)
    struck = strike(struck, slotsOf(phrase, segment), lanes)
    placement.push(...lanes)
  }
  return placement
}

export function expandSegment(
  phrase: Phrase,
  segment: Segment,
  struck: LastStruckMs,
): Placement {
  if (segment.pattern === "lanes") return parseLanes(segment)
  const slots = slotsOf(phrase, segment)
  if (segment.pattern === "keep") return slots.map(({ lanes }) => [...lanes])

  const leads = slots.map((_, step) => leadLane(segment, step))
  let current = struck
  return slots.map((slot, step) => {
    const chord = chooseChord(leads[step]!, slot, (lane) =>
      collides(lane, step, current),
    )
    current = strike(current, [slot], [chord])
    return chord
  })

  function collides(lane: number, step: number, last: LastStruckMs) {
    const { timeMs } = slots[step]!
    const upcoming = slots
      .slice(step + 1)
      .find((_, offset) => leads[step + 1 + offset] === lane)?.timeMs
    const next = upcoming ?? phrase.after[lane]?.timeMs ?? Infinity
    return (
      isShort(timeMs - last[lane]!, phrase.jackGapMs) ||
      isShort(next - timeMs, phrase.jackGapMs)
    )
  }
}

export function struckBefore(phrase: Phrase): LastStruckMs {
  return phrase.before.map((neighbor) => neighbor?.timeMs ?? -Infinity)
}

export function strike(
  struck: LastStruckMs,
  slots: readonly Slot[],
  placement: Placement,
): LastStruckMs {
  const next = [...struck]
  for (const [index, { timeMs }] of slots.entries()) {
    for (const lane of placement[index]!) next[lane] = timeMs
  }
  return next
}

export function slotsOf(phrase: Phrase, { slots: [first, last] }: Segment) {
  return phrase.slots.slice(first, last + 1)
}

function leadLane(
  pattern: Exclude<Pattern, { pattern: "lanes" | "keep" }>,
  step: number,
): number {
  switch (pattern.pattern) {
    case "alternate": {
      const cycle = towards(ALTERNATE_CYCLE, pattern.direction)
      return laneOf(
        cycle[(cycle.indexOf(pattern.start) + step) % cycle.length]!,
      )
    }
    case "trill":
      return laneOf(step % 2 === 0 ? pattern.start : pattern.partner)
    case "stairs": {
      const start = laneOf(pattern.start)
      const progress =
        (pattern.direction === "right" ? start : LAST - start) + step
      const climbed =
        pattern.turn === "fold"
          ? LAST - Math.abs((progress % (LAST * 2)) - LAST)
          : progress % KEYS.length
      return pattern.direction === "right" ? climbed : LAST - climbed
    }
    case "jack":
      return laneOf(pattern.start)
  }
}

function chooseChord(
  lead: number,
  { noteCount }: Slot,
  collides: (lane: number) => boolean,
): number[] {
  const companions = COMPANIONS[KEYS[lead]!].map(laneOf)
  const free = companions.filter((lane) => !collides(lane))
  const blocked = companions.filter(collides)
  return [lead, ...[...free, ...blocked].slice(0, noteCount - 1)].toSorted(
    (a, b) => a - b,
  )
}

function towards(cycle: readonly Key[], direction: Direction = "right") {
  return direction === "right" ? cycle : cycle.toReversed()
}
