export const COLUMNS = 4096

/** 低音・中音・高音ごとの、列ごとの最大振幅。帯域の中で最も大きい所を 1 とする。 */
export type Waveform = Record<"low" | "mid" | "high", Float32Array>

export function createWaveform(samples: Float32Array, rate: number): Waveform {
  const waveform: Waveform = {
    low: new Float32Array(COLUMNS),
    mid: new Float32Array(COLUMNS),
    high: new Float32Array(COLUMNS),
  }
  const lowRatio = smoothing(200, rate)
  const highRatio = smoothing(2_500, rate)
  const perColumn = COLUMNS / samples.length
  let low1 = 0
  let low2 = 0
  let high1 = 0
  let high2 = 0
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]!
    low1 += (sample - low1) * lowRatio
    low2 += (low1 - low2) * lowRatio
    high1 += (sample - high1) * highRatio
    high2 += (high1 - high2) * highRatio
    const column = Math.floor(i * perColumn)
    keepMax(waveform.low, column, Math.abs(low2))
    keepMax(waveform.mid, column, Math.abs(high2 - low2))
    keepMax(waveform.high, column, Math.abs(sample - high2))
  }
  for (const values of Object.values(waveform)) normalize(values)
  return waveform
}

function normalize(values: Float32Array) {
  const peak = values.reduce((highest, value) => Math.max(highest, value), 0)
  if (peak > 0) values.forEach((value, index) => (values[index] = value / peak))
}

function smoothing(cutoff: number, rate: number) {
  return 1 - Math.exp((-2 * Math.PI * cutoff) / rate)
}

function keepMax(values: Float32Array, index: number, value: number) {
  if (value > values[index]!) values[index] = value
}
