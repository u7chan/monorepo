const LENGTH_SECONDS = 0.06

/** ノーツの位置に手拍子を焼き込んだ、曲と同じ長さの波形を作る。 */
export function renderClaps(
  times: Iterable<number>,
  rate: number,
  length: number,
) {
  const claps = new Float32Array(length)
  const clap = synthesize(rate)
  let previous = Number.NaN
  for (const time of times) {
    // 同時押しで重ねると、そこだけ音量が 2 倍になる
    if (time === previous) continue
    previous = time
    const start = Math.round((time / 1000) * rate)
    for (let i = Math.max(-start, 0); i < clap.length; i++) {
      if (start + i >= length) break
      claps[start + i]! += clap[i]!
    }
  }
  return claps
}

function synthesize(rate: number) {
  const samples = new Float32Array(Math.round(rate * LENGTH_SECONDS))
  let seed = 1
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate
    seed = (seed * 16_807) % 2_147_483_647
    const noise = (seed / 2_147_483_647) * 2 - 1
    const tone = Math.sin(2 * Math.PI * 2_100 * t) * Math.exp(-t * 130)
    samples[i] = noise * Math.exp(-t * 190) * 0.45 + tone * 0.35
  }
  return samples
}
