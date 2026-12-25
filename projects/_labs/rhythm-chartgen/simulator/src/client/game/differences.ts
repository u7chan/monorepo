import type { Track } from "./session"

export function differences(left: Track, right: Track) {
  if (left.times.length !== right.times.length)
    throw new Error("左右で打鍵数が異なります")
  const result: number[] = []
  for (let i = 0; i < left.times.length; i++) {
    const time = left.times[i]!
    if (time !== right.times[i]) throw new Error("左右で打鍵時刻が異なります")
    if (left.lanes[i] !== right.lanes[i] && result.at(-1) !== time)
      result.push(time)
  }
  return result
}
