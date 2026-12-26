import { signal } from "hono/jsx/signal"
import { player } from "../player"
import { changeHiSpeed, settings } from "../settings"
import { HI_SPEED, travelMs } from "../stage/hiSpeed"
import { Scene } from "../stage/scene"

const LINE_HEIGHT = 32
const failure = signal<string | undefined>(undefined)
const fingers = new Map<number, number>()
let primary: Scene | undefined
const mount = (canvas: HTMLCanvasElement) => connectCanvas(canvas, false)
const mountReference = (canvas: HTMLCanvasElement) =>
  connectCanvas(canvas, true)

function connectCanvas(canvas: HTMLCanvasElement, reference: boolean) {
  let scene: Scene | undefined
  let detach = () => {}
  const connect = () => {
    try {
      scene = new Scene(canvas)
    } catch (error) {
      failure.value = error instanceof Error ? error.message : String(error)
      return
    }
    resize()
    if (!reference) primary = scene
    detach = reference ? player.attachReference(scene) : player.attach(scene)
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
  const lane = primary?.laneAt(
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

export function Stage({ showOverview }: { showOverview?: () => void }) {
  const compare = !!showOverview
  return (
    <section class="stage" aria-label="譜面">
      {compare && (
        <div class="pair-title">
          <strong>
            {player.song.value?.summary.id}{" "}
            <small>{settings.auto.value ? "自動" : "手動"}</small>
          </strong>
          <div class="pair-actions">
            <button
              type="button"
              disabled={!player.reference.value}
              onClick={showOverview}
            >
              譜面俯瞰
            </button>
            <button
              type="button"
              disabled={!player.reference.value}
              onClick={() => player.swap()}
            >
              ⇄ 左右入替
            </button>
          </div>
          <strong>
            {player.reference.value?.summary.id} <small>自動</small>
          </strong>
        </div>
      )}
      <canvas
        ref={mount}
        onPointerDown={press}
        onPointerUp={release}
        onPointerCancel={release}
        onWheel={scroll}
      />
      {compare && (
        <canvas aria-label="比較譜面" ref={mountReference} onWheel={scroll} />
      )}
      <Options />
      <Status />
    </section>
  )
}

function Options() {
  const tapping = player.playing.value && !settings.auto.value
  return (
    <div class={tapping ? "options tapping" : "options"}>
      <HiSpeed />
      {player.reference.value ? <Difference /> : <Meter />}
      <AutoPlay />
    </div>
  )
}

function Difference() {
  const available = player.changes.value.get(player.difficulty.value)?.length
  return (
    <button
      class="difference"
      type="button"
      disabled={!available}
      onClick={() => player.nextDifference()}
    >
      {available ? "次の差へ" : "配置差なし"}
    </button>
  )
}

function HiSpeed() {
  const value = settings.hiSpeed.value
  return (
    <div class="hi-speed" role="group" aria-label="ハイスピード">
      <button
        type="button"
        aria-label="遅くする"
        disabled={value <= HI_SPEED.min}
        title="Shift を押しながらで 0.1 ずつ"
        onClick={(event: MouseEvent) =>
          changeHiSpeed(event.shiftKey ? -0.1 : -0.5)
        }
      >
        −
      </button>
      <output>
        <small aria-hidden="true">HI-SPEED</small>
        <span>
          {value.toFixed(1)} <small>{travelMs(value).toFixed(0)} ms</small>
        </span>
      </output>
      <button
        type="button"
        aria-label="速くする"
        disabled={value >= HI_SPEED.max}
        title="Shift を押しながらで 0.1 ずつ"
        onClick={(event: MouseEvent) =>
          changeHiSpeed(event.shiftKey ? 0.1 : 0.5)
        }
      >
        ＋
      </button>
    </div>
  )
}

function AutoPlay() {
  return (
    <button
      type="button"
      class="auto"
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
