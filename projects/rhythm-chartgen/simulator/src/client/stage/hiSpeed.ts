export const HI_SPEED = { min: 1, max: 20, step: 0.1, initial: 8 }

export function adjustHiSpeed(value: number, amount: number) {
  // 足した値をそのまま使うと、0.1 の誤差がたまって 8.299999999999999 のようになる
  const rounded = Math.round((value + amount) * 10) / 10
  return Math.min(Math.max(rounded, HI_SPEED.min), HI_SPEED.max)
}

/** ノーツが画面の上端に現れてから判定ラインに届くまでの時間（ms） */
export function travelMs(hiSpeed: number) {
  return 4_000 / hiSpeed
}
