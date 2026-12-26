export const KEYS = ["D", "F", "J", "K"] as const
export const HANDS = ["left", "right"] as const

export type Key = (typeof KEYS)[number]
export type Hand = (typeof HANDS)[number]

export const laneOf = (key: Key) => KEYS.indexOf(key)

export const keyOf = (lane: number): string => KEYS[lane] ?? `レーン ${lane}`

export const handOf = (lane: number): Hand =>
  lane * 2 < KEYS.length ? "left" : "right"

export const mirrorKey = (key: Key): Key => KEYS[KEYS.length - 1 - laneOf(key)]!

export const chordName = (lanes: readonly number[]) =>
  lanes
    .toSorted((a, b) => a - b)
    .map(keyOf)
    .join("")
