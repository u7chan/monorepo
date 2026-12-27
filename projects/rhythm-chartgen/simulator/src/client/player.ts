import { batch, signal } from "hono/jsx/signal"
import {
  type Chart,
  DIFFICULTIES,
  type Difficulty,
  type Master,
  parseChart,
  parseMaster,
  type SongSummary,
} from "../shared/contract"
import { trialRange, type Pair } from "../shared/pair"
import {
  createTimeline,
  sameTiming,
  type Timeline,
  waitBefore,
} from "../shared/timeline"
import { renderClaps } from "./audio/clap"
import { LEAD_IN_MS, type Loop, Transport } from "./audio/transport"
import {
  createTrack,
  type JudgeEvent,
  Session,
  type Tally,
  type Track,
} from "./game/session"
import { differences } from "./game/differences"
import { settings } from "./settings"
import { travelMs } from "./stage/hiSpeed"
import type { Frame, Scene } from "./stage/scene"
import { createWaveform, type Waveform } from "./timeline/waveform"

const EFFECT_TAIL_MS = 3_200

export type Song = {
  summary: SongSummary
  timeline: Timeline
  master: Master
  charts: Map<Difficulty, { chart: Chart; track: Track }>
  music: AudioBuffer
  waveform: Waveform
}

export type Performance = {
  fps: number
  slowest: number
  draw: number
  latency: number
}

class Player {
  readonly song = signal<Song | undefined>(undefined)
  readonly original = signal<Song | undefined>(undefined)
  readonly imported = signal<Chart | undefined>(undefined)
  readonly variants = signal(new Map<string, Song>())
  readonly mode = signal("標準")
  readonly comparison = signal("標準")
  readonly reference = signal<Song | undefined>(undefined)
  readonly changes = signal(new Map<Difficulty, number[]>())
  readonly loading = signal<string | undefined>(undefined)
  readonly error = signal<string | undefined>(undefined)
  readonly difficulty = signal<Difficulty>("normal")
  readonly playing = signal(false)
  readonly tally = signal<Tally | undefined>(undefined)
  readonly loop = signal<Loop | undefined>(undefined)
  readonly performance = signal<Performance | undefined>(undefined)

  readonly #context = new AudioContext({ latencyHint: "interactive" })
  readonly #transport = new Transport(this.#context)
  readonly #spectrum = new Uint8Array(
    this.#transport.analyser.frequencyBinCount,
  )
  readonly #listeners = new Set<(position: number) => void>()
  readonly #meter = { frames: 0, draw: 0, slowest: 0, since: 0, last: 0 }
  #session?: Session
  #scene?: Scene
  #referenceScene?: Scene
  #referenceSession?: Session
  #request = 0
  #resumeAfterScrub = false
  #modeBeforeImport = "標準"
  #lastPosition = -LEAD_IN_MS
  #activeUntil = 0

  constructor() {
    settings.rate.subscribe((rate) => this.#transport.setRate(rate))
    settings.volume.subscribe((volume) => this.#transport.setVolume(volume))
    const setClapVolume = () =>
      this.#transport.setClapVolume(
        settings.clap.value ? settings.clapVolume.value : 0,
      )
    settings.clap.subscribe(setClapVolume)
    settings.clapVolume.subscribe(setClapVolume)
    settings.clapSound.subscribe(() => {
      const song = this.song.value
      if (song)
        this.#transport.replaceClap(this.#claps(song, this.difficulty.value))
    })
    settings.auto.subscribe(() => this.restart())
    settings.meter.subscribe((enabled) => {
      if (enabled) return
      // 再表示した直後に古い計測値が一瞬出ないよう消す
      this.#meter.since = 0
      this.performance.value = undefined
    })
    for (const setting of Object.values(settings))
      setting.subscribe(() => this.redraw())
    // 再生ボタンまで待つと、出力の立ち上がりの音切れが曲の頭に重なる
    for (const type of ["pointerdown", "keydown"]) {
      window.addEventListener(type, () => void this.#context.resume(), {
        once: true,
      })
    }
    requestAnimationFrame(this.#frame)
  }

  get position() {
    return this.#transport.positionAt(performance.now())
  }

  get #anchor() {
    return this.#transport.anchorAt(performance.now())
  }

  get duration() {
    return this.#transport.duration
  }

  attachReference(scene: Scene) {
    this.#referenceScene = scene
    this.#showChart()
    return () => {
      this.#referenceScene = undefined
    }
  }

  attach(scene: Scene) {
    this.#scene = scene
    this.#showChart()
    return () => {
      this.#scene = undefined
    }
  }

  onFrame(listener: (position: number) => void) {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  async load(summary: SongSummary, pair?: Pair) {
    const request = ++this.#request
    this.pause()
    batch(() => {
      this.loading.value = summary.id
      this.error.value = undefined
    })
    try {
      const [song, other] = await Promise.all([
        fetchSong(summary, this.#context),
        pair && fetchCharts(pair.right),
      ])
      const changes = new Map<Difficulty, number[]>()
      if (other && pair) {
        for (const difficulty of DIFFICULTIES) {
          const left = song.charts.get(difficulty)
          const right = other.get(difficulty)
          if (!left || !right) {
            song.charts.delete(difficulty)
            other.delete(difficulty)
            delete song.summary.noteCounts[difficulty]
          } else {
            for (const { chart } of [left, right]) {
              if (
                chart.audio.offsetMs !== song.master.audio.offsetMs ||
                !sameTiming(chart.timing, song.master.timing)
              )
                throw new Error("比較する譜面の時間軸が一致しません")
            }
            changes.set(difficulty, differences(left.track, right.track))
          }
        }
        if (!changes.has("expert")) throw new Error("EXPERT がありません")
        trialRange(song.timeline, pair.bars, song.music.duration * 1000)
      }
      if (request !== this.#request) return
      this.#transport.load(
        song.music,
        this.#claps(song, this.#pickDifficulty(song)),
      )
      batch(() => {
        this.changes.value = changes
        this.reference.value =
          pair && other
            ? {
                ...song,
                summary: {
                  ...pair.right,
                  noteCounts: Object.fromEntries(
                    [...other].map(([d, { track }]) => [d, track.times.length]),
                  ),
                },
                charts: other,
              }
            : undefined
        this.original.value = song
        this.imported.value = undefined
        this.variants.value = new Map()
        this.mode.value = "標準"
        this.song.value = song
        this.difficulty.value = this.#pickDifficulty(song)
        this.loop.value = undefined
      })
      this.#showChart()
      if (pair) this.focusBars(pair.bars)
      else this.restart()
    } catch (error) {
      if (request !== this.#request) return
      console.error(error)
      this.error.value = error instanceof Error ? error.message : String(error)
    } finally {
      if (request === this.#request) this.loading.value = undefined
    }
  }

  useArrangement(mode: string, chart?: Chart) {
    const original = this.original.value
    if (!original) return
    if (chart) {
      const charts = new Map(original.charts)
      charts.set("expert", { chart, track: createTrack(chart) })
      const summary = {
        ...original.summary,
        noteCounts: {
          ...original.summary.noteCounts,
          expert: chart.notes.length,
        },
      }
      this.variants.value = new Map(this.variants.value).set(mode, {
        ...original,
        charts,
        summary,
      })
    }
    const song = this.variants.value.get(mode) ?? original
    this.#select(song, "expert", mode)
  }

  selectImport(chart: Chart) {
    const original = this.original.value
    if (!original) return
    const charts = new Map(original.charts)
    charts.set(chart.difficulty, { chart, track: createTrack(chart) })
    this.imported.value = chart
    if (this.mode.value !== "JSON") this.#modeBeforeImport = this.mode.value
    this.#select({ ...original, charts }, chart.difficulty, "JSON")
  }

  #select(song: Song, difficulty: Difficulty, mode: string) {
    batch(() => {
      this.song.value = song
      this.mode.value = mode
      this.difficulty.value = difficulty
    })
    this.#transport.replaceClap(this.#claps(song, difficulty))
    this.#showChart()
    this.restart()
  }

  focusBars(bars: Pair["bars"]) {
    const song = this.song.value
    if (!song) return
    const range = trialRange(song.timeline, bars, this.duration)
    this.#setLoop(range)
    this.seek(range.start)
  }

  nextDifference() {
    const times = this.changes.value.get(this.difficulty.value)
    if (!times?.length) return
    this.pause()
    const lead = travelMs(settings.hiSpeed.value) / 2 - settings.offset.value
    const next = times.find((ms) => ms > this.position + lead + 1) ?? times[0]!
    this.seek(Math.max(0, next - lead))
  }

  swap() {
    const left = this.song.value
    const right = this.reference.value
    if (!left || !right) return
    batch(() => {
      this.song.value = right
      this.reference.value = left
    })
    this.#transport.replaceClap(this.#claps(right, this.difficulty.value))
    this.#showChart()
    this.restart()
  }

  selectDifficulty(difficulty: Difficulty) {
    if (this.mode.value === "JSON") {
      const original = this.original.value
      if (!original?.charts.has(difficulty)) return
      if (this.comparison.value === "標準")
        this.comparison.value = this.#modeBeforeImport
      this.#select(original, difficulty, "標準")
      return
    }
    const song = this.song.value
    if (!song?.charts.has(difficulty) || difficulty === this.difficulty.value)
      return
    this.difficulty.value = difficulty
    this.#transport.replaceClap(this.#claps(song, difficulty))
    this.#showChart()
    this.restart()
  }

  unload() {
    this.#request++
    this.#transport.clear()
    this.playing.value = false
    this.#session = undefined
    this.#referenceSession = undefined
    this.#referenceScene?.clear()
    this.changes.value = new Map()
    this.reference.value = undefined
    this.#lastPosition = -LEAD_IN_MS
    this.#scene?.clear()
    batch(() => {
      this.original.value = undefined
      this.imported.value = undefined
      this.variants.value = new Map()
      this.mode.value = "標準"
      this.song.value = undefined
      this.loading.value = undefined
      this.error.value = undefined
      this.loop.value = undefined
      this.tally.value = undefined
    })
    for (const listener of this.#listeners) listener(-LEAD_IN_MS)
    this.redraw()
  }

  toggle() {
    if (this.#transport.playing) this.pause()
    else this.play()
  }

  play() {
    const timeline = this.song.value?.timeline
    if (!timeline) return
    if (this.position >= this.duration) this.seek(-LEAD_IN_MS)
    const loop = this.loop.value
    if (loop && this.position >= loop.end) this.seek(loop.start)
    const wait = waitBefore(
      timeline,
      Math.max(this.position, 0),
      settings.waitBeats.value,
    )
    if (wait > 0) {
      this.#session?.closeBefore(this.position - settings.offset.value)
      this.#referenceSession?.closeBefore(this.position - settings.offset.value)
    }
    void this.#transport.play(wait)
    // 待ちで戻った分を、区間の繰り返しで戻ったと取り違えないようにする
    this.#lastPosition = this.position
    this.playing.value = true
  }

  rewind() {
    const { playing } = this.#transport
    if (playing) this.pause()
    this.seek(-LEAD_IN_MS)
    if (playing) this.play()
  }

  pause() {
    this.#transport.pause()
    this.playing.value = false
    this.redraw()
  }

  seek(position: number) {
    this.#transport.seek(position)
    this.restart()
  }

  /** 拍単位で前後する。拍の途中にいるときは、まず近い拍にそろえる。 */
  step(beats: number) {
    const timeline = this.song.value?.timeline
    if (!timeline) return
    const beat = timeline.toTick(this.#anchor) / timeline.ticksPerBeat
    const from = beats > 0 ? Math.floor(beat + 0.05) : Math.ceil(beat - 0.05)
    this.seek(timeline.toMs((from + beats) * timeline.ticksPerBeat))
  }

  /** 画面の縦方向の長さ（px）だけ、譜面を送る。 */
  scroll(pixels: number) {
    if (!this.#scene) return
    this.seek(
      this.#anchor +
        this.#scene.toDuration(pixels, travelMs(settings.hiSpeed.value)),
    )
  }

  startScrub() {
    this.#resumeAfterScrub = this.#transport.playing
    this.pause()
  }

  scrub(position: number) {
    this.seek(position)
    this.#transport.preview(position)
  }

  endScrub() {
    if (this.#resumeAfterScrub) this.play()
    this.#resumeAfterScrub = false
  }

  /** いまの位置に近い拍を、区間の端にする。 */
  markLoop(edge: keyof Loop) {
    const timeline = this.song.value?.timeline
    if (!timeline) return
    const beat = Math.round(
      timeline.toTick(this.#anchor) / timeline.ticksPerBeat,
    )
    const at = Math.min(
      Math.max(timeline.toMs(beat * timeline.ticksPerBeat), 0),
      this.duration,
    )
    const loop = {
      start: 0,
      end: this.duration,
      ...this.loop.value,
      [edge]: at,
    }
    if (loop.end - loop.start < 100) {
      if (edge === "start") loop.end = this.duration
      else loop.start = 0
    }
    if (loop.end - loop.start >= 100) this.#setLoop(loop)
  }

  clearLoop() {
    this.#setLoop(undefined)
  }

  press(lane: number, time: number) {
    this.#scene?.press(lane)
    this.redraw()
    if (this.#transport.playing) {
      this.#session?.press(
        lane,
        this.#transport.positionAt(time) - settings.offset.value,
      )
    }
  }

  release(lane: number) {
    this.#scene?.release(lane, performance.now())
    this.redraw()
  }

  #setLoop(loop: Loop | undefined) {
    this.#transport.setLoop(loop)
    this.loop.value = loop
    this.restart()
  }

  #pickDifficulty({ charts }: Song): Difficulty {
    const wanted = this.difficulty.value
    return charts.has(wanted) ? wanted : [...charts.keys()][0]!
  }

  #claps({ charts, music }: Song, difficulty: Difficulty) {
    const { track } = charts.get(difficulty)!
    const buffer = this.#context.createBuffer(1, music.length, music.sampleRate)
    buffer.copyToChannel(
      renderClaps(
        track.times,
        music.sampleRate,
        music.length,
        settings.clapSound.value,
      ),
      0,
    )
    return buffer
  }

  #showChart() {
    const song = this.song.value
    const selected = song?.charts.get(this.difficulty.value)
    const other = this.reference.value?.charts.get(this.difficulty.value)
    if (other && song) {
      this.#referenceScene?.setChart(other.chart, other.track)
      this.#referenceScene?.setEvents(song.master.events)
    }
    if (!this.#scene || !song || !selected) return
    this.#scene.setChart(selected.chart, selected.track)
    this.#scene.setEvents(song.master.events)
    this.redraw()
  }

  /** いまの位置から成績を数え直す。 */
  restart() {
    const selected = this.song.value?.charts.get(this.difficulty.value)
    if (!selected) return
    this.#session = new Session(
      selected.track,
      settings.auto.value,
      this.#onJudge,
    )
    this.#lastPosition = this.position
    const anchor = this.#anchor - settings.offset.value
    this.#session.seek(anchor)
    const other = this.reference.value?.charts.get(this.difficulty.value)
    this.#referenceSession = other
      ? new Session(other.track, true, (event) =>
          this.#referenceScene?.judge(event, true, performance.now()),
        )
      : undefined
    this.#referenceSession?.seek(anchor)
    this.#referenceScene?.clearEffects()
    this.#publishTally()
    this.#scene?.clearEffects()
    this.redraw()
  }

  #onJudge = (event: JudgeEvent) => {
    this.#scene?.judge(event, settings.auto.value, performance.now())
    this.#publishTally()
  }

  #publishTally() {
    const { tally } = this.#session!
    this.tally.value = { ...tally, counts: { ...tally.counts } }
  }

  /** 止まっている間は描画を休むので、画面を変えたら呼ぶ。 */
  redraw() {
    this.#activeUntil = performance.now() + EFFECT_TAIL_MS
  }

  #frame = (time: number) => {
    requestAnimationFrame(this.#frame)
    this.#transport.sync(time)
    const playing = this.#transport.playing
    this.playing.value = playing
    if (!playing && time > this.#activeUntil) return

    const started = performance.now()
    const position = this.#transport.positionAt(time)
    if (playing) this.#advance(position, time)
    this.#draw(position, time, playing)
    for (const listener of this.#listeners) listener(position)
    this.#measure(time, performance.now() - started)
  }

  #advance(position: number, time: number) {
    const session = this.#session
    if (!session) return
    const offset = settings.offset.value
    const loop = this.loop.value
    if (loop && position < this.#lastPosition - 50) {
      // いまの位置から始めると、区間の頭にあるノーツが過ぎたことになって叩けない
      session.seek(loop.start - offset - 1)
      this.#referenceSession?.seek(loop.start - offset - 1)
    }
    this.#lastPosition = position
    session.advance(position - offset)
    this.#referenceSession?.advance(position - offset)
    if (position < this.duration) return
    this.pause()
    if (!session.auto) this.#scene?.announce(resultOf(session.tally), time)
  }

  #draw(position: number, time: number, playing: boolean) {
    const session = this.#session
    if (!this.#scene || !session) return
    if (playing && settings.wall.value) {
      this.#transport.analyser.getByteFrequencyData(this.#spectrum)
    }
    const frame: Frame = {
      position: position - settings.offset.value,
      time,
      states: session.states,
      combo: session.tally.combo,
      auto: session.auto,
      playing,
      travel: travelMs(settings.hiSpeed.value),
      noteColors: settings.noteColors.value,
      noteEffects: settings.noteEffects.value,
      showEvents: settings.events.value,
      wall: settings.wall.value,
      spectrum: playing ? this.#spectrum : undefined,
    }
    this.#scene.draw(frame)
    const other = this.#referenceSession
    if (other)
      this.#referenceScene?.draw({
        ...frame,
        states: other.states,
        combo: other.tally.combo,
        auto: true,
      })
  }

  #measure(time: number, draw: number) {
    if (!settings.meter.value) return
    const meter = this.#meter
    // 初回は since=0 からの経過を混ぜず、次の 1 秒から測る
    if (meter.since === 0) {
      Object.assign(meter, {
        frames: 0,
        draw: 0,
        slowest: 0,
        since: time,
        last: time,
      })
      return
    }
    meter.frames++
    meter.draw += draw
    meter.slowest = Math.max(meter.slowest, time - meter.last)
    meter.last = time
    const elapsed = time - meter.since
    if (elapsed < 1_000) return
    if (elapsed < 2_000) {
      this.performance.value = {
        fps: (meter.frames * 1_000) / elapsed,
        slowest: meter.slowest,
        draw: meter.draw / meter.frames,
        latency:
          (this.#context.outputLatency || this.#context.baseLatency || 0) *
          1_000,
      }
    }
    Object.assign(meter, { frames: 0, draw: 0, slowest: 0, since: time })
  }
}

function resultOf({ counts }: Tally) {
  if (counts.miss > 0) return "FINISH"
  return counts.great + counts.good > 0 ? "FULL COMBO" : "ALL PERFECT"
}

async function getFile(summary: SongSummary, name: string) {
  const response = await fetch(
    `/songs/${encodeURIComponent(summary.id)}/${name}`,
  )
  if (!response.ok)
    throw new Error(`${name} を読み込めませんでした（${response.status}）`)
  return response
}

async function fetchCharts(summary: SongSummary): Promise<Song["charts"]> {
  const available = DIFFICULTIES.filter(
    (d) => summary.noteCounts[d] !== undefined,
  )
  return new Map(
    await Promise.all(
      available.map(async (d) => {
        const response = await getFile(summary, d + ".json")
        const chart = parseChart(await response.json())
        if (chart.difficulty !== d)
          throw new Error("譜面の難易度が一致しません")
        return [d, { chart, track: createTrack(chart) }] as const
      }),
    ),
  )
}

async function fetchSong(
  summary: SongSummary,
  context: AudioContext,
): Promise<Song> {
  const [music, master, charts] = await Promise.all([
    getFile(summary, summary.audioFile)
      .then((response) => response.arrayBuffer())
      .then((data) => context.decodeAudioData(data)),
    getFile(summary, "master.json").then(async (response) =>
      parseMaster(await response.json()),
    ),
    fetchCharts(summary),
  ])
  return {
    summary: { ...summary, noteCounts: { ...summary.noteCounts } },
    master,
    music,
    timeline: createTimeline(master.timing, master.audio.offsetMs),
    charts,
    waveform: createWaveform(music.getChannelData(0), music.sampleRate),
  }
}

export const player = new Player()
