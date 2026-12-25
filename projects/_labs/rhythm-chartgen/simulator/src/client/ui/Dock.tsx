import { computed, signal } from "hono/jsx/signal"
import { LEAD_IN_MS } from "../audio/transport"
import { player } from "../player"
import { type Bar, drawTimeline } from "../timeline/draw"
import { formatTime } from "./format"
import { PauseIcon, PlayIcon, RewindIcon } from "./icons"

const time = signal("0:00.0")
const place = signal("")
const seconds = signal(0)

player.onFrame((position) => {
  time.value = formatTime(position, 1)
  seconds.value = Math.max(Math.floor(position / 1_000), 0)
  place.value = placeOf(position)
})

function placeOf(position: number) {
  const timeline = player.song.value?.timeline
  if (!timeline) return ""
  const tick = timeline.toTick(position)
  if (tick < 0) return ""
  const beat =
    Math.floor((tick % timeline.ticksPerBar) / timeline.ticksPerBeat) + 1
  return `${Math.floor(tick / timeline.ticksPerBar) + 1} 小節 ${beat} 拍`
}

export function Dock() {
  return (
    <section class="dock" aria-label="再生">
      <Controls />
      <Timeline />
    </section>
  )
}

function Controls() {
  const ready = player.song.value !== undefined
  const playing = player.playing.value
  const loop = player.loop.value
  return (
    <div class="controls">
      <button
        type="button"
        class="round"
        aria-label="先頭へ"
        disabled={!ready}
        onClick={() => player.seek(-LEAD_IN_MS)}
      >
        <RewindIcon />
      </button>
      <button
        type="button"
        class="round main"
        aria-label={playing ? "停止" : "再生"}
        disabled={!ready}
        onClick={() => player.toggle()}
      >
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <p class="clock">
        <b>{time}</b>
        <span>/ {formatTime(player.song.value?.summary.durationMs ?? 0)}</span>
        <i>{place}</i>
      </p>
      <div class="loop" role="group" aria-label="繰り返す区間">
        <span aria-hidden="true">区間</span>
        <button
          type="button"
          disabled={!ready}
          onClick={() => player.markLoop("start")}
        >
          始点
        </button>
        <button
          type="button"
          disabled={!ready}
          onClick={() => player.markLoop("end")}
        >
          終点
        </button>
        <button
          type="button"
          disabled={!loop}
          onClick={() => player.clearLoop()}
        >
          解除
        </button>
      </div>
    </div>
  )
}

const hover = signal<{ x: number; label: string } | undefined>(undefined)

function Timeline() {
  const loop = computed(() => {
    const song = player.song.value
    const range = player.loop.value
    if (!song || !range) return "display: none"
    const total = song.music.duration * 1_000
    return `left: ${(range.start / total) * 100}%; width: ${((range.end - range.start) / total) * 100}%`
  })
  const total = Math.floor((player.song.value?.summary.durationMs ?? 0) / 1_000)
  return (
    <div
      class="timeline"
      role="slider"
      tabIndex={0}
      aria-label="再生位置"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={seconds}
      aria-valuetext={computed(
        () =>
          `${formatTime(seconds.value * 1_000)} / ${formatTime(total * 1_000)}`,
      )}
      onPointerDown={startScrub}
      onPointerMove={moveScrub}
      onPointerUp={endScrub}
      onPointerCancel={endScrub}
      onPointerLeave={() => (hover.value = undefined)}
    >
      <canvas ref={mountCanvas} />
      <div class="loop-range" style={loop} />
      <div class="head" ref={mountHead} />
      <Hint />
    </div>
  )
}

function Hint() {
  if (!hover.value) return null
  return (
    <div
      class="hint"
      style={`left: clamp(0px, ${hover.value.x}px - 6.5em, 100% - 13em)`}
    >
      {hover.value.label}
    </div>
  )
}

function mountCanvas(canvas: HTMLCanvasElement) {
  const draw = () => {
    const song = player.song.value
    const track = song?.charts.get(player.difficulty.value)?.track
    if (canvas.clientWidth === 0) return
    if (!song || !track) {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height)
      return
    }
    const bars: Bar[] = []
    const { timeline, music, waveform } = song
    const duration = music.duration * 1_000
    for (let bar = 0; ; bar++) {
      const ms = timeline.toMs(bar * timeline.ticksPerBar)
      if (ms >= duration) break
      if (ms >= 0) bars.push({ number: bar + 1, ms })
    }
    drawTimeline(canvas, { waveform, track, bars, duration })
  }
  const observer = new ResizeObserver(draw)
  observer.observe(canvas)
  const stops = [
    player.song.subscribe(draw),
    player.difficulty.subscribe(draw),
    () => observer.disconnect(),
  ]
  return () => stops.forEach((stop) => stop())
}

/** 毎フレーム動くのはこの要素だけにし、transform で動かして再レイアウトを避ける。 */
function mountHead(head: HTMLElement) {
  return player.onFrame((position) => {
    const ratio = Math.min(Math.max(position / (player.duration || 1), 0), 1)
    head.style.transform = `translateX(${(ratio * 100).toFixed(3)}%)`
  })
}

let scrubbing = false

function positionOf(event: PointerEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const ratio = Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1)
  return { x: ratio * box.width, position: ratio * player.duration }
}

function startScrub(event: PointerEvent) {
  if (!player.song.value || event.button !== 0) return
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  scrubbing = true
  player.startScrub()
  player.scrub(positionOf(event).position)
}

function moveScrub(event: PointerEvent) {
  if (!player.song.value) return
  const { x, position } = positionOf(event)
  const place = placeOf(position)
  hover.value = {
    x,
    label: place
      ? `${formatTime(position, 1)} ・ ${place}`
      : formatTime(position, 1),
  }
  if (scrubbing) player.scrub(position)
}

function endScrub(event: PointerEvent) {
  if (!scrubbing) return
  scrubbing = false
  if (event.pointerType !== "mouse") hover.value = undefined
  player.endScrub()
}
