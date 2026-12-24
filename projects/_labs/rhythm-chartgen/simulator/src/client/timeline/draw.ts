import { lowerBound, type Track } from "../game/session"
import { COLUMNS, type Waveform } from "./waveform"

const RULER = 16
const DENSITY = 24
const DENSITY_WINDOW = 1_000
const DENSITY_FULL = 11

export type Bar = { number: number; ms: number }

export function drawTimeline(
  canvas: HTMLCanvasElement,
  {
    waveform,
    track,
    bars,
    duration,
  }: { waveform: Waveform; track: Track; bars: Bar[]; duration: number },
) {
  const ratio = Math.min(devicePixelRatio, 2)
  const { clientWidth: width, clientHeight: height } = canvas
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  const context = canvas.getContext("2d")!
  context.scale(ratio, ratio)

  drawBars(context, bars, duration, width, height)
  drawWaveform(context, waveform, width, RULER, height - RULER - DENSITY)
  drawDensity(context, track, duration, width, height)
}

function drawBars(
  context: CanvasRenderingContext2D,
  bars: Bar[],
  duration: number,
  width: number,
  height: number,
) {
  const spacing =
    (width / duration) * ((bars[1]?.ms ?? duration) - (bars[0]?.ms ?? 0))
  const step = [1, 2, 4, 8, 16, 32].find((count) => count * spacing >= 44) ?? 64
  context.font = "10px ui-monospace, Menlo, Consolas, monospace"
  context.textBaseline = "middle"
  for (const { number, ms } of bars) {
    const x = Math.round((ms / duration) * width)
    const major = (number - 1) % step === 0
    context.fillStyle = major ? "#f4efe64d" : "#f4efe61a"
    context.fillRect(x, major ? 0 : RULER - 4, 1, major ? height : 4)
    if (!major || x > width - 18) continue
    context.fillStyle = "#f4efe699"
    context.fillText(String(number), x + 4, RULER / 2)
  }
}

function drawWaveform(
  context: CanvasRenderingContext2D,
  waveform: Waveform,
  width: number,
  top: number,
  height: number,
) {
  const middle = top + height / 2
  for (const [name, color, gain] of [
    ["low", "#ff6a2b", 1],
    ["mid", "#f4efe6", 0.62],
    ["high", "#5ce1d6", 0.3],
  ] as const) {
    const values = waveform[name]
    context.fillStyle = color
    for (let x = 0; x < width; x++) {
      const from = Math.floor((x / width) * COLUMNS)
      const to = Math.max(Math.floor(((x + 1) / width) * COLUMNS), from + 1)
      let peak = 0
      for (let column = from; column < to; column++)
        peak = Math.max(peak, values[column]!)
      const half = Math.max(peak * gain * (height / 2 - 2), 0.5)
      context.fillRect(x, middle - half, 0.75, half * 2)
    }
  }
}

function drawDensity(
  context: CanvasRenderingContext2D,
  track: Track,
  duration: number,
  width: number,
  height: number,
) {
  const step = 4
  for (let x = 0; x < width; x += step) {
    const center = ((x + step / 2) / width) * duration
    const count =
      lowerBound(track.times, center + DENSITY_WINDOW / 2) -
      lowerBound(track.times, center - DENSITY_WINDOW / 2)
    const level = Math.min(count / DENSITY_FULL, 1)
    const size = Math.max(level * (DENSITY - 4), count > 0 ? 1 : 0)
    context.fillStyle = `color-mix(in oklab, #ff6a2b ${Math.round(level * 130)}%, #7d7a75)`
    context.fillRect(x, height - size, step - 1, size)
  }
}
