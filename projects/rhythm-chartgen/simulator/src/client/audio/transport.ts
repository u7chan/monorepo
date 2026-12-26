import { OutputClock } from "./clock"

/** 曲の頭から始めるときに、最初のノーツが落ちてくるまでの余白（ms） */
export const LEAD_IN_MS = 1500
const FADE = 0.005
const GRAIN = 0.09

export type Loop = { start: number; end: number }

/**
 * AudioContext の時刻 context からは、曲の position から rate 倍で進む。
 * position が entry より前なら、entry までは音を出さずに譜面だけを流す。
 */
type Segment = {
  context: number
  position: number
  entry: number
  rate: number
  loop?: Loop
}
type Voice = {
  source: AudioBufferSourceNode
  gain: GainNode
  startsAt: number
}
type Part = "music" | "clap"

/** 位置はすべて曲の先頭からの ms。先頭より前（助走）は負になる。 */
export class Transport {
  readonly analyser: AnalyserNode
  readonly #clock: OutputClock
  readonly #master: GainNode
  readonly #clapLevel: GainNode
  #buffers?: Record<Part, AudioBuffer>
  #voices: Partial<Record<Part, Voice>> = {}
  #segments: Segment[] = []
  #resting = -LEAD_IN_MS
  #rate = 1
  #loop?: Loop
  #grainEnds = 0

  constructor(readonly context: AudioContext) {
    this.#clock = new OutputClock(context)
    this.#master = context.createGain()
    this.#clapLevel = context.createGain()
    this.#clapLevel.gain.value = 0
    this.analyser = context.createAnalyser()
    this.analyser.fftSize = 1024
    this.analyser.smoothingTimeConstant = 0.7
    this.#clapLevel.connect(this.#master)
    this.#master.connect(this.analyser)
    this.analyser.connect(context.destination)
    // 電話の着信などで音だけ止められると、譜面だけが流れ続けてしまう
    context.addEventListener("statechange", () => {
      if (context.state !== "running") this.pause()
    })
  }

  get playing() {
    return this.#segments.length > 0
  }

  get duration() {
    return (this.#buffers?.music.duration ?? 0) * 1000
  }

  sync(time: number) {
    this.#clock.sync(time)
  }

  /** @param time `performance.now()` やイベントの `timeStamp`（ms） */
  positionAt(time: number) {
    if (!this.playing) return this.#resting
    return this.#positionOf(this.#clock.contextTimeAt(time))
  }

  /** 待ちの間は音が始まる位置、それ以外はいまの位置。 */
  anchorAt(time: number) {
    if (!this.playing) return this.#resting
    const contextTime = this.#clock.contextTimeAt(time)
    return this.#entryOf(contextTime) ?? this.#positionOf(contextTime)
  }

  load(music: AudioBuffer, clap: AudioBuffer) {
    this.pause()
    this.#buffers = { music, clap }
    this.#loop = undefined
    this.#resting = -LEAD_IN_MS
  }

  clear() {
    this.pause()
    this.#buffers = undefined
    this.#loop = undefined
    this.#resting = -LEAD_IN_MS
  }

  replaceClap(clap: AudioBuffer) {
    if (!this.#buffers) return
    this.#buffers.clap = clap
    if (this.playing) this.#launch("clap")
  }

  /** @param wait 音を出す前に、譜面だけを流す長さ（曲の ms） */
  async play(wait = 0) {
    if (this.playing || !this.#buffers) return
    const entry = this.#resting
    const position = Math.min(entry, Math.max(entry, 0) - wait)
    this.#begin(this.#soon, position, entry)
    // 待ってから鳴らし始めると、iOS は利用者の操作による再生とみなさない
    await this.context.resume()
  }

  pause(time = performance.now()) {
    if (!this.playing) return
    // 書き出し済みの位置で止めると、耳に届いていない分だけ表示が先へ飛ぶ
    this.#resting = this.anchorAt(time)
    this.#segments = []
    const { currentTime } = this.context
    this.#stop("music", currentTime)
    this.#stop("clap", currentTime)
  }

  seek(position: number) {
    this.#resting = Math.min(Math.max(position, -LEAD_IN_MS), this.duration)
    if (!this.playing) return
    this.#segments = []
    this.#begin(this.#soon, this.#resting)
  }

  /** 止めたまま、指定した位置の音だけを短く鳴らす。 */
  preview(position: number) {
    const { currentTime, state } = this.context
    if (!this.#buffers || this.playing || position < 0) return
    if (state !== "running" || currentTime < this.#grainEnds) return
    const { source, gain } = this.#createVoice("music")
    gain.gain.setValueAtTime(0, currentTime)
    gain.gain.linearRampToValueAtTime(0.6, currentTime + GRAIN / 4)
    gain.gain.linearRampToValueAtTime(0, currentTime + GRAIN)
    source.start(currentTime, position / 1000, GRAIN * this.#rate)
    this.#grainEnds = currentTime + GRAIN * 0.75
  }

  setRate(rate: number) {
    this.#rate = rate
    this.#continue()
  }

  setLoop(loop: Loop | undefined) {
    this.#loop = loop
    this.#continue()
  }

  setVolume(volume: number) {
    this.#master.gain.value = volume
  }

  setClapVolume(volume: number) {
    this.#clapLevel.gain.value = volume
  }

  // currentTime ちょうどに予約すると、音声スレッドは既にその先を書き出していて、フェードの途中から始まる
  get #soon() {
    return (
      this.context.currentTime +
      Math.max(0.02, (this.context.baseLatency || 0) * 2)
    )
  }

  #continue() {
    if (!this.playing) return
    const at = this.#soon
    this.#begin(at, this.#positionOf(at), this.#entryOf(at))
  }

  #begin(at: number, position: number, entry = position) {
    const loop = this.#loop
    const shift = loop && entry >= loop.end ? loop.start - entry : 0
    // 1 つ前までの対応を捨てると、まだ耳に届いていない変更が先に画面へ出る
    this.#segments = [
      ...this.#segments.slice(-8),
      {
        context: at,
        position: position + shift,
        entry: entry + shift,
        rate: this.#rate,
        loop,
      },
    ]
    this.#launch("music")
    this.#launch("clap")
  }

  #launch(part: Part) {
    this.#stop(part)
    const { context, rate, loop } = this.#segments.at(-1)!
    const when = Math.max(context, this.#soon)
    const position = this.#positionOf(when)
    const from = Math.max(this.#entryOf(when) ?? position, 0)
    const startsAt = when + (from - position) / 1000 / rate
    const { source, gain } = this.#createVoice(part)
    gain.gain.setValueAtTime(0, startsAt)
    gain.gain.linearRampToValueAtTime(1, startsAt + FADE)
    if (loop) {
      source.loop = true
      source.loopStart = loop.start / 1000
      source.loopEnd = loop.end / 1000
    }
    source.start(startsAt, from / 1000)
    this.#voices[part] = { source, gain, startsAt }
  }

  /** @param cancelBefore 音の出始めがこの時刻より後なら、鳴らさずに取り消す */
  #stop(part: Part, cancelBefore = this.#soon) {
    const voice = this.#voices[part]
    if (!voice) return
    this.#voices[part] = undefined
    if (cancelBefore < voice.startsAt) {
      voice.source.stop()
      return
    }
    const at = Math.max(this.#soon, voice.startsAt + FADE)
    voice.gain.gain.setValueAtTime(1, at)
    voice.gain.gain.linearRampToValueAtTime(0, at + FADE)
    voice.source.stop(at + FADE)
  }

  #createVoice(part: Part) {
    const source = this.context.createBufferSource()
    const gain = this.context.createGain()
    // 1 のままだと、開始時刻の丸めでフェードインの直前に 1 サンプルだけ全音量で漏れる
    gain.gain.value = 0
    source.buffer = this.#buffers![part]
    source.playbackRate.value = this.#rate
    source
      .connect(gain)
      .connect(part === "music" ? this.#master : this.#clapLevel)
    return { source, gain }
  }

  #reach(contextTime: number) {
    const segment =
      this.#segments.findLast(({ context }) => context <= contextTime) ??
      this.#segments[0]!
    const elapsed = Math.max(contextTime - segment.context, 0) * 1000
    return { ...segment, reached: segment.position + elapsed * segment.rate }
  }

  #entryOf(contextTime: number) {
    const { reached, entry } = this.#reach(contextTime)
    return reached < entry ? entry : undefined
  }

  #positionOf(contextTime: number) {
    const { reached, loop } = this.#reach(contextTime)
    if (!loop || reached < loop.end) return Math.min(reached, this.duration)
    return loop.start + ((reached - loop.start) % (loop.end - loop.start))
  }
}
