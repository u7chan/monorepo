const FLOOR_DB = -60
const CEILING_DB = -10
const BAR_MS = 50
const BAR_WIDTH = 3
const BAR_STEP = 5

export function loudness(samples: Float32Array): number {
  const power = samples.reduce((sum, value) => sum + value * value, 0) / samples.length
  const db = 10 * Math.log10(power || Number.MIN_VALUE)
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / (CEILING_DB - FLOOR_DB)))
}

export function startWaveform(canvas: HTMLCanvasElement, stream: MediaStream): () => void {
  const audio = new AudioContext()
  const analyser = audio.createAnalyser()
  analyser.fftSize = 2048
  audio.createMediaStreamSource(stream).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  const still = matchMedia('(prefers-reduced-motion: reduce)')
  const context = canvas.getContext('2d')!
  const levels: number[] = []

  const draw = () => {
    analyser.getFloatTimeDomainData(samples)
    levels.push(loudness(samples))
    const { clientWidth: width, clientHeight: height } = canvas
    const count = Math.floor(width / BAR_STEP)
    if (levels.length > count) levels.splice(0, levels.length - count)

    canvas.width = width * devicePixelRatio
    canvas.height = height * devicePixelRatio
    context.scale(devicePixelRatio, devicePixelRatio)
    context.fillStyle = getComputedStyle(canvas).color
    if (still.matches) {
      context.fillRect(0, height / 2 - 4, width * levels.at(-1)!, 8)
      return
    }
    for (const [index, level] of levels.entries()) {
      const bar = Math.max(BAR_WIDTH, level * height)
      context.beginPath()
      context.roundRect(width - (levels.length - index) * BAR_STEP, (height - bar) / 2, BAR_WIDTH, bar, BAR_WIDTH / 2)
      context.fill()
    }
  }
  const timer = setInterval(draw, BAR_MS)
  return () => {
    clearInterval(timer)
    void audio.close()
  }
}
