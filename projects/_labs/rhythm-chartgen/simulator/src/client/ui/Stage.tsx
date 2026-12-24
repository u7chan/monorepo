import { signal } from "hono/jsx/signal"
import { player } from "../player"
import { settings } from "../settings"
import { Scene } from "../stage/scene"

const LINE_HEIGHT = 32
const failure = signal<string | undefined>(undefined)
const fingers = new Map<number, number>()
let scene: Scene | undefined

function mount(canvas: HTMLCanvasElement) {
  let detach = () => {}
  const connect = () => {
    try {
      scene = new Scene(canvas)
    } catch (error) {
      failure.value = error instanceof Error ? error.message : String(error)
      return
    }
    resize()
    detach = player.attach(scene)
  }
  const resize = () => {
    const ratio = Math.min(devicePixelRatio, 2)
    const { clientWidth: width, clientHeight: height } = canvas
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    scene?.resize(width, height, ratio)
    player.redraw()
  }
  const lose = (event: Event) => {
    event.preventDefault()
    detach()
  }

  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  canvas.addEventListener("webglcontextlost", lose)
  canvas.addEventListener("webglcontextrestored", connect)
  connect()
  return () => {
    observer.disconnect()
    canvas.removeEventListener("webglcontextlost", lose)
    canvas.removeEventListener("webglcontextrestored", connect)
    detach()
  }
}

function press(event: PointerEvent) {
  const canvas = event.currentTarget as HTMLCanvasElement
  const lane = scene?.laneAt(
    event.clientX - canvas.getBoundingClientRect().left,
  )
  if (lane === undefined) return
  canvas.setPointerCapture(event.pointerId)
  fingers.set(event.pointerId, lane)
  player.press(lane, event.timeStamp)
}

function release(event: PointerEvent) {
  const lane = fingers.get(event.pointerId)
  fingers.delete(event.pointerId)
  if (lane !== undefined && ![...fingers.values()].includes(lane))
    player.release(lane)
}

function scroll(event: WheelEvent) {
  event.preventDefault()
  const pixels =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? event.deltaY * LINE_HEIGHT
      : event.deltaY
  player.scroll(-pixels)
}

export function Stage() {
  return (
    <section class="stage" aria-label="譜面">
      <canvas
        ref={mount}
        onPointerDown={press}
        onPointerUp={release}
        onPointerCancel={release}
        onWheel={scroll}
      />
      <AutoPlay />
      <Status />
      <Meter />
    </section>
  )
}

function AutoPlay() {
  return (
    <button
      type="button"
      class={player.playing.value ? "auto playing" : "auto"}
      aria-pressed={`${settings.auto.value}`}
      onClick={() => (settings.auto.value = !settings.auto.value)}
    >
      自動演奏
    </button>
  )
}

function Status() {
  const message = failure.value ?? player.error.value
  if (message)
    return (
      <p class="status" role="alert">
        {message}
      </p>
    )
  if (player.loading.value) return <p class="status">読み込み中…</p>
  return null
}

function Meter() {
  const measured = player.performance.value
  if (!settings.meter.value || !measured) return null
  return (
    <dl class="meter">
      <dt>描画</dt>
      <dd>{measured.fps.toFixed(0)} fps</dd>
      <dt>最長の間隔</dt>
      <dd>{measured.slowest.toFixed(1)} ms</dd>
      <dt>1 回の処理</dt>
      <dd>{measured.draw.toFixed(2)} ms</dd>
      <dt>音の遅れ</dt>
      <dd>{measured.latency.toFixed(0)} ms</dd>
    </dl>
  )
}
