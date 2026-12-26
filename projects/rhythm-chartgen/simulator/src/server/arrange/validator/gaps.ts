import type { Note } from "../tools/contract"

export type KeyPair = {
  lane: number
  fromTick: number
  toTick: number
  gapMs: number
}

const ROUNDING_MS = 1e-6

/** ちょうど下限の間隔が、時刻計算の丸めだけで違反にならないようにする */
export const isShort = (gapMs: number, limitMs: number) =>
  gapMs < limitMs - ROUNDING_MS

/** 間に別の鍵の打鍵が入る場合も含めた、同じ鍵の前後の組 */
export function sameKeyPairs(
  notes: readonly Pick<Note, "tick" | "lane">[],
  toMs: (tick: number) => number,
): KeyPair[] {
  const last = new Map<number, number>()
  const pairs: KeyPair[] = []
  for (const { tick, lane } of notes.toSorted((a, b) => a.tick - b.tick)) {
    const fromTick = last.get(lane)
    last.set(lane, tick)
    if (fromTick === undefined || fromTick === tick) continue
    pairs.push({
      lane,
      fromTick,
      toTick: tick,
      gapMs: toMs(tick) - toMs(fromTick),
    })
  }
  return pairs
}

export const pairId = ({
  lane,
  fromTick,
  toTick,
}: Pick<KeyPair, "lane" | "fromTick" | "toTick">) =>
  `${lane}:${fromTick}:${toTick}`
