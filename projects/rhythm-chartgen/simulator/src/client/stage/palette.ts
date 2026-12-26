import type { Judgement } from "../game/session"

export type Color = readonly [red: number, green: number, blue: number]

const hex = (value: number): Color => [
  ((value >> 16) & 255) / 255,
  ((value >> 8) & 255) / 255,
  (value & 255) / 255,
]

export const BONE = hex(0xf4efe6)
export const ORANGE = hex(0xff6a2b)
export const MINT = hex(0x5ce1d6)
export const AMBER = hex(0xffc64d)
export const RED = hex(0xff4d4d)
export const VIOLET = hex(0xb08cff)
export const PANEL = hex(0x0f0f11)
export const BLACK = hex(0x000000)

export const JUDGEMENT_COLORS: Record<Judgement, Color> = {
  perfect: BONE,
  great: AMBER,
  good: MINT,
  miss: RED,
}

export function laneColor(lane: number): Color {
  return lane === 0 || lane === 3 ? BONE : ORANGE
}

/** 拍の細かさごとの色。4 分・8 分・16 分・3 連系の順。 */
export function rhythmColor(tick: number, ticksPerBeat: number): Color {
  const position = tick % ticksPerBeat
  if (position === 0) return ORANGE
  if (position === ticksPerBeat / 2) return BONE
  if (position % (ticksPerBeat / 4) === 0) return MINT
  return VIOLET
}
