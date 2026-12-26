import { type Chart, LANES, type Master } from "../../shared/contract"
import { createTimeline } from "../../shared/timeline"
import {
  HIT,
  type JudgeEvent,
  type Judgement,
  lowerBound,
  MISSED,
  SKIPPED,
  type Track,
  WINDOWS,
} from "../game/session"
import {
  AMBER,
  BLACK,
  BONE,
  type Color,
  JUDGEMENT_COLORS,
  laneColor,
  MINT,
  ORANGE,
  PANEL,
  RED,
  rhythmColor,
} from "./palette"
import { Sprites } from "./sprites"
import { Wall } from "./wall"

const EFFECTS = 24
const EFFECT_MS = 320
const MARKS = 32
const MARK_MS = 2_500
const MESSAGE_MS = 550
const KEY_LABELS = "DFJK"

export type NoteColors = "lane" | "rhythm"

export type Frame = {
  /** 曲の位置（ms） */
  position: number
  /** 画面の時刻（ms）。演出の経過を測る */
  time: number
  states: Uint8Array
  combo: number
  auto: boolean
  playing: boolean
  /** ノーツが画面の上端から判定ラインに届くまでの時間（ms） */
  travel: number
  noteColors: NoteColors
  noteEffects: boolean
  showEvents: boolean
  wall: boolean
  spectrum: Uint8Array | undefined
}

type Layout = {
  width: number
  height: number
  ratio: number
  lane: number
  left: number
  right: number
  line: number
}

export class Scene {
  readonly #gl: WebGL2RenderingContext
  readonly #sprites: Sprites
  readonly #wall: Wall
  #layout: Layout = {
    width: 1,
    height: 1,
    ratio: 1,
    lane: 1,
    left: 0,
    right: 1,
    line: 1,
  }
  #track: Track = {
    times: new Float64Array(),
    lanes: new Uint8Array(),
    ticks: [],
  }
  #colors: { lane: Color[]; rhythm: Color[] } = { lane: [], rhythm: [] }
  #beats = new Float64Array()
  #beatsPerBar = 4
  #events: Master["events"] = []
  #eventTimes = new Float64Array()

  readonly #pressed = new Uint8Array(LANES)
  readonly #released = new Float64Array(LANES).fill(-1e9)
  readonly #effects = Array.from({ length: EFFECTS }, () => ({
    lane: 0,
    judgement: "perfect" as Judgement,
    time: -1e9,
  }))
  readonly #marks = Array.from({ length: MARKS }, () => ({
    error: 0,
    time: -1e9,
  }))
  #nextEffect = 0
  #nextMark = 0
  #message = { judgement: "perfect" as Judgement, error: 0, time: -1e9 }
  #banner = { text: "", time: -1e9 }

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: "high-performance",
    })
    if (!gl) throw new Error("このブラウザでは WebGL2 を使えません")
    this.#gl = gl
    this.#wall = new Wall(gl)
    this.#sprites = new Sprites(gl)
  }

  resize(width: number, height: number, ratio: number) {
    const lane = Math.min(Math.max(Math.floor((width - 24) / LANES), 24), 92)
    const left = Math.round((width - lane * LANES) / 2)
    const keys = Math.min(Math.max(height * 0.13, 52), 92)
    this.#layout = {
      width,
      height,
      ratio,
      lane,
      left,
      right: left + lane * LANES,
      line: Math.round(height - keys - 14),
    }
    this.#gl.viewport(0, 0, width * ratio, height * ratio)
  }

  laneAt(x: number) {
    const { left, lane, right } = this.#layout
    const margin = lane / 2
    if (x < left - margin || x > right + margin) return
    return Math.min(Math.max(Math.floor((x - left) / lane), 0), LANES - 1)
  }

  /** 画面上の縦の長さ（px）を、曲の時間（ms）に直す */
  toDuration(pixels: number, travel: number) {
    return (pixels / this.#layout.line) * travel
  }

  setChart(chart: Chart, track: Track) {
    const timeline = createTimeline(chart.timing, chart.audio.offsetMs)
    this.#track = track
    this.#colors = {
      lane: Array.from(track.lanes, laneColor),
      rhythm: track.ticks.map((tick) =>
        rhythmColor(tick, timeline.ticksPerBeat),
      ),
    }
    this.#beatsPerBar = timeline.ticksPerBar / timeline.ticksPerBeat
    const count = Math.max(
      Math.ceil(
        timeline.toTick(chart.audio.durationMs) / timeline.ticksPerBeat,
      ),
      0,
    )
    this.#beats = Float64Array.from({ length: count }, (_, beat) =>
      timeline.toMs(beat * timeline.ticksPerBeat),
    )
  }

  setEvents(events: Master["events"]) {
    this.#events = events
    this.#eventTimes = Float64Array.from(events, ({ timeMs }) => timeMs)
  }

  press(lane: number) {
    this.#pressed[lane] = 1
  }

  release(lane: number, time: number) {
    if (!this.#pressed[lane]) return
    this.#pressed[lane] = 0
    this.#released[lane] = time
  }

  judge({ lane, judgement, error }: JudgeEvent, auto: boolean, time: number) {
    this.#message = { judgement, error: auto ? 0 : error, time }
    if (judgement === "miss") return
    this.#effects[this.#nextEffect] = { lane, judgement, time }
    this.#nextEffect = (this.#nextEffect + 1) % EFFECTS
    if (judgement !== "good") {
      const { lane: width, line } = this.#layout
      this.#wall.ripple(lane, (lane + 0.5 - LANES / 2) * width, line, time)
    }
    if (auto) {
      this.#released[lane] = time
    } else {
      this.#marks[this.#nextMark] = { error, time }
      this.#nextMark = (this.#nextMark + 1) % MARKS
    }
  }

  announce(text: string, time: number) {
    this.#banner = { text, time }
  }

  clearEffects() {
    for (const effect of this.#effects) effect.time = -1e9
    for (const mark of this.#marks) mark.time = -1e9
    this.#message.time = -1e9
    this.#banner.time = -1e9
  }

  clear() {
    this.clearEffects()
    this.#gl.clearColor(0.043, 0.043, 0.047, 1)
    this.#gl.clear(this.#gl.COLOR_BUFFER_BIT)
  }

  draw(frame: Frame) {
    const { width, height, ratio, left, right } = this.#layout
    if (frame.wall) {
      this.#wall.draw({
        width,
        height,
        ratio,
        left,
        right,
        spectrum: frame.spectrum,
        beat: this.#pulse(frame),
        time: frame.time,
      })
    } else {
      this.#gl.clearColor(0.043, 0.043, 0.047, 1)
      this.#gl.clear(this.#gl.COLOR_BUFFER_BIT)
    }
    this.#drawPanel(frame)
    this.#drawBeats(frame)
    if (frame.showEvents) this.#drawEvents(frame)
    this.#drawNotes(frame)
    this.#drawLine(frame)
    if (frame.noteEffects) this.#drawEffects(frame)
    this.#drawMessages(frame)
    this.#sprites.flush(width, height, ratio)
  }

  #pulse({ position, playing }: Frame) {
    if (!playing) return 0
    const next = lowerBound(this.#beats, position + 0.001)
    const start = this.#beats[next - 1]
    return start === undefined ? 0 : Math.exp(-(position - start) / 110)
  }

  #drawPanel({ time }: Frame) {
    const sprites = this.#sprites
    const { height, lane, left, right, line } = this.#layout
    sprites.box(left - 14, -8, right - left + 28, height + 16, BLACK, 0.55, 8)
    sprites.box(left - 5, 0, right - left + 10, height, PANEL)
    sprites.box(left + lane, 0, lane * 2, height, BONE, 0.022)

    sprites.additive = true
    for (let index = 0; index < LANES; index++) {
      const since = time - this.#released[index]!
      const strength = this.#pressed[index]
        ? 1
        : Math.max(1 - since / 160, 0) ** 2
      const reach = line * 0.62
      sprites.fade(
        left + index * lane,
        line - reach,
        lane,
        reach,
        laneColor(index),
        strength * 0.3,
        1,
        2.2,
      )
    }
    sprites.additive = false

    for (let index = 1; index < LANES; index++) {
      sprites.box(left + index * lane - 0.5, 0, 1, line, BONE, 0.09)
    }
    for (const x of [left - 5, right + 2]) {
      sprites.box(x, 0, 3, height, BONE, 0.3)
    }
  }

  #drawBeats({ position, travel }: Frame) {
    const { left, right, line } = this.#layout
    const first = lowerBound(this.#beats, position - travel)
    for (let index = first; index < this.#beats.length; index++) {
      const y = this.#y(this.#beats[index]!, position, travel)
      if (y < -2) break
      if (y > line) continue
      const bar = index % this.#beatsPerBar === 0
      this.#sprites.box(
        left,
        y - (bar ? 1 : 0.5),
        right - left,
        bar ? 2 : 1,
        BONE,
        bar ? 0.34 : 0.1,
      )
    }
  }

  /** 採用しなかったものも含む検出結果を、量子化する前の時刻のままレーンの左に並べる。 */
  #drawEvents({ position, travel }: Frame) {
    const { left, height } = this.#layout
    for (
      let index = lowerBound(this.#eventTimes, position - travel);
      index < this.#events.length;
      index++
    ) {
      const y = this.#y(this.#eventTimes[index]!, position, travel)
      if (y < -2) break
      if (y > height) continue
      const length = 6 + this.#events[index]!.importance * 44
      this.#sprites.box(left - 10 - length, y - 1.5, length, 3, MINT, 0.85, 1.5)
    }
  }

  #drawNotes({ position, travel, states, noteColors }: Frame) {
    const sprites = this.#sprites
    const { lane, left, height, line } = this.#layout
    const { times, lanes } = this.#track
    const colors = this.#colors[noteColors]
    // 幅だけで決めると、背の低い画面で前後のノーツがくっついて見える
    const thickness = Math.round(
      Math.min(Math.max(Math.min(lane * 0.23, line * 0.034), 12), 20),
    )
    for (
      let index = lowerBound(times, position - travel);
      index < times.length;
      index++
    ) {
      const y = this.#y(times[index]!, position, travel)
      if (y < -thickness) break
      const state = states[index]
      if (state === HIT || state === SKIPPED || y > height + thickness) continue
      // 再開前の待ちでは、見逃し済みのノーツがもう一度上から流れてくる
      if (state === MISSED && times[index]! > position) continue
      const x = left + lanes[index]! * lane + 3
      const passed = state === MISSED || times[index]! < position - WINDOWS.good
      const color = passed ? RED : colors[index]!
      sprites.box(
        x,
        y - thickness / 2,
        lane - 6,
        thickness,
        color,
        passed ? 0.25 : 1,
        3,
        0.38,
      )
      if (!passed) {
        sprites.box(x + 4, y - thickness / 2 + 3, lane - 14, 2, BONE, 0.75, 1)
      }
    }
  }

  #drawLine({ time }: Frame) {
    const sprites = this.#sprites
    const { height, lane, left, right, line } = this.#layout
    const width = right - left
    sprites.box(left, line + 7, width, height - line, PANEL)
    sprites.additive = true
    sprites.glow(left - 20, line - 26, width + 40, 52, MINT, 0.22)
    sprites.additive = false
    sprites.box(left - 2, line - 2.5, width + 4, 5, MINT, 1, 2)
    sprites.box(left - 2, line - 1, width + 4, 2, BONE, 0.9, 1)

    const top = line + 14
    const size = height - top - 10
    for (let index = 0; index < LANES; index++) {
      const color = laneColor(index)
      const x = left + index * lane + 5
      const since = time - this.#released[index]!
      const strength = this.#pressed[index]
        ? 1
        : Math.max(1 - since / 160, 0) ** 2
      sprites.box(x, top, lane - 10, size, color, 0.1 + strength * 0.75, 6, 0.3)
      sprites.ring(x, top, lane - 10, size, color, 0.45, 6, 1.5)
      sprites.text(
        KEY_LABELS[index]!,
        x + lane / 2 - 5,
        top + size / 2,
        2.4,
        strength > 0.5 ? PANEL : color,
      )
    }
  }

  #drawEffects({ time }: Frame) {
    const sprites = this.#sprites
    const { lane, left, line } = this.#layout
    sprites.additive = true
    for (const effect of this.#effects) {
      const age = (time - effect.time) / EFFECT_MS
      if (age < 0 || age >= 1) continue
      const color =
        effect.judgement === "perfect"
          ? laneColor(effect.lane)
          : JUDGEMENT_COLORS[effect.judgement]
      const x = left + (effect.lane + 0.5) * lane
      const fade = (1 - age) ** 2
      const spread = lane * (0.9 + age * 0.55)
      const rise = 22 + age * 46
      sprites.glow(
        x - lane,
        line - lane * 0.8,
        lane * 2,
        lane * 1.6,
        color,
        fade * 0.75,
      )
      sprites.box(
        x - lane / 2 + 2,
        line - 9,
        lane - 4,
        18,
        BONE,
        (1 - age * 2.5) * 0.9,
        3,
      )
      sprites.ring(
        x - spread / 2,
        line - rise / 2,
        spread,
        rise,
        color,
        fade,
        7,
        2.5,
      )
    }
    sprites.additive = false
  }

  #drawMessages({ time, combo, auto }: Frame) {
    const sprites = this.#sprites
    const { left, right, lane, line } = this.#layout
    const x = (left + right) / 2
    const scale = lane / 92

    const { judgement, error } = this.#message
    const age = time - this.#message.time
    if (combo >= 2) {
      const bump = 1 + Math.max(1 - age / 90, 0) * 0.12
      sprites.text(
        String(combo),
        x,
        line * 0.34,
        6.5 * scale * bump,
        BONE,
        0.92,
      )
      sprites.text("COMBO", x, line * 0.34 + 38 * scale, 1.8 * scale, BONE, 0.5)
    }
    if (age < MESSAGE_MS) {
      const pop = 1 + Math.max(1 - age / 70, 0) * 0.25
      const alpha = Math.min((MESSAGE_MS - age) / 180, 1)
      const flash = judgement === "perfect" && Math.floor(time / 45) % 2 === 0
      const color = flash ? AMBER : JUDGEMENT_COLORS[judgement]
      sprites.text(
        judgement.toUpperCase(),
        x,
        line * 0.62,
        3.6 * scale * pop,
        color,
        alpha,
      )
      if (!auto && judgement !== "miss" && judgement !== "perfect") {
        const late = error > 0
        sprites.text(
          late ? "SLOW" : "FAST",
          x,
          line * 0.62 + 28 * scale,
          1.9 * scale,
          late ? ORANGE : MINT,
          alpha,
        )
      }
    }
    if (auto) sprites.text("AUTO PLAY", x, line * 0.71, 1.8 * scale, MINT, 0.6)
    else this.#drawTimingMeter(time, x, line * 0.71, lane * 1.4)

    const shown = time - this.#banner.time
    if (shown >= 0 && shown < 3_000) {
      const alpha = Math.min((3_000 - shown) / 500, 1)
      sprites.text(this.#banner.text, x, line * 0.48, 3.4 * scale, AMBER, alpha)
    }
  }

  #drawTimingMeter(time: number, x: number, y: number, reach: number) {
    const sprites = this.#sprites
    let drawn = false
    for (const mark of this.#marks) {
      const age = (time - mark.time) / MARK_MS
      if (age < 0 || age >= 1) continue
      if (!drawn) {
        drawn = true
        sprites.box(x - reach, y - 1, reach * 2, 2, BONE, 0.14, 1)
        sprites.box(x - 1, y - 8, 2, 16, BONE, 0.7, 1)
      }
      const color =
        Math.abs(mark.error) <= WINDOWS.perfect
          ? BONE
          : mark.error > 0
            ? ORANGE
            : MINT
      sprites.box(
        x + (mark.error / WINDOWS.good) * reach - 1,
        y - 6,
        2,
        12,
        color,
        (1 - age) * 0.8,
        1,
      )
    }
  }

  #y(time: number, position: number, travel: number) {
    return this.#layout.line * (1 - (time - position) / travel)
  }
}
