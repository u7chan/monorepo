export type ClapSound = "clap" | "click" | "wood" | "hat"

type Voice = {
  seconds: number
  at: (t: number, noise: number, brightNoise: number) => number
}

const ring = (t: number, hz: number, decay: number) =>
  Math.sin(2 * Math.PI * hz * t) * Math.exp(-t * decay)

const VOICES: Record<ClapSound, Voice> = {
  clap: {
    seconds: 0.12,
    at: (t, noise, brightNoise) => {
      const burst = t < 0.02 ? Math.exp(-(t % 0.01) * 250) : 0
      const tail = t < 0.02 ? 0 : Math.exp(-(t - 0.02) * 55)
      return (noise * 0.35 + brightNoise * 0.4) * (burst + tail)
    },
  },
  click: {
    seconds: 0.06,
    at: (t, noise) =>
      noise * Math.exp(-t * 190) * 0.45 + ring(t, 2_100, 130) * 0.35,
  },
  wood: {
    seconds: 0.08,
    at: (t, noise) =>
      ring(t, 1_050, 75) * 0.5 +
      ring(t, 1_720, 110) * 0.25 +
      noise * Math.exp(-t * 900) * 0.15,
  },
  hat: {
    seconds: 0.07,
    at: (t, _, brightNoise) => brightNoise * Math.exp(-t * 85) * 0.6,
  },
}

/** ノーツの位置にクラップ音を焼き込んだ、曲と同じ長さの波形を作る。 */
export function renderClaps(
  times: Iterable<number>,
  rate: number,
  length: number,
  sound: ClapSound,
) {
  const claps = new Float32Array(length)
  const clap = synthesize(rate, VOICES[sound])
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

function synthesize(rate: number, { seconds, at }: Voice) {
  const samples = new Float32Array(Math.round(rate * seconds))
  let seed = 1
  let previous = 0
  for (let i = 0; i < samples.length; i++) {
    seed = (seed * 16_807) % 2_147_483_647
    const noise = (seed / 2_147_483_647) * 2 - 1
    samples[i] = at(i / rate, noise, (noise - previous) / 2)
    previous = noise
  }
  return samples
}
