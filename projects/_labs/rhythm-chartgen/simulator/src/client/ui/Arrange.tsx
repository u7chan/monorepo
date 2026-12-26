import { signal } from "hono/jsx/signal"
import { parseChart } from "../../shared/contract"
import { lastPlayableBar } from "../../shared/pair"
import { sameTiming } from "../../shared/timeline"
import { player } from "../player"
import { Overview } from "./Overview"
import { busy, noticeError } from "./Library"

const visible = signal(false)
const first = signal(1)
const ai = signal(false)
const rolls = signal(true)
const full = signal(false)
const info = signal(new Map<string, { start: number; label: string }>())
const pattern = "パターン強化"
const model = "AIアレンジ"

player.original.subscribe(() => {
  first.value = 1
  info.value = new Map()
})
function lastBar() {
  const { timeline, master } = player.song.value!
  return lastPlayableBar(timeline, master.audio.durationMs, player.duration)
}
function move(delta: number) {
  first.value = Math.max(1, Math.min(lastBar(), first.value + delta))
}
function current() {
  const t = player.song.value!.timeline
  first.value = Math.max(
    1,
    Math.min(
      lastBar() - 3,
      Math.floor(t.toTick(player.position) / t.ticksPerBar) + 1,
    ),
  )
}
export function MainOverview() {
  if (
    !visible.value ||
    !player.song.value ||
    player.loading.value ||
    player.error.value
  )
    return null
  return (
    <Overview
      bars={[first.value, Math.min(lastBar(), first.value + 3)]}
      close={() => (visible.value = false)}
      move={move}
    />
  )
}

async function generate(mode: string) {
  const song = player.original.value
  if (!song || busy.value) return
  const start = mode === pattern && full.value ? 0 : first.value
  const includeRolls = rolls.value
  noticeError.value = undefined
  busy.value = mode + "を生成中…"
  try {
    const response = await fetch(
      "/api/songs/" + encodeURIComponent(song.summary.id) + "/arrange",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Chartgen": "arrange",
        },
        body: JSON.stringify({
          mode: mode === pattern ? "pattern" : "ai",
          start,
          rolls: includeRolls,
        }),
      },
    )
    const data = await response.json()
    if (!response.ok) throw new Error(data.error ?? "生成に失敗しました")
    if (song !== player.original.value) return
    const chart = parseChart(data.chart)
    if (
      !sameTiming(chart.timing, song.master.timing) ||
      chart.audio.offsetMs !== song.master.audio.offsetMs ||
      chart.audio.durationMs !== song.master.audio.durationMs
    )
      throw new Error("曲が更新されました。読み込み直してください。")
    const range = start ? start + "〜" + (start + 3) + "小節" : "全曲"
    info.value = new Map(info.value).set(mode, {
      start,
      label: [
        range,
        includeRolls ? "ロール " + data.restored + "箇所" : "",
        mode === model && !data.calls ? "反復候補なし・AI未使用" : "",
        data.fallback ? "基本配置 " + data.fallback + "区間" : "",
      ]
        .filter(Boolean)
        .join(" ・ "),
    })
    player.useArrangement(mode, chart)
    focus(mode)
    visible.value = true
  } catch (error) {
    noticeError.value =
      error instanceof Error ? error.message : "生成に失敗しました"
  } finally {
    busy.value = undefined
  }
}

function focus(mode: string) {
  const entry = info.value.get(mode)
  if (!entry) return
  if (!entry.start) {
    player.clearLoop()
    return
  }
  first.value = entry.start
  player.focusBars([entry.start, entry.start + 3])
}

export function Arrange() {
  const song = player.song.value
  if (!song) return null
  const disabled = !!busy.value || !!player.loading.value
  const last = lastBar()
  const tooShort = last < 4
  const short = first.value + 3 > last
  const expert = player.difficulty.value === "expert"
  return (
    <div class="arrange">
      <button
        class="view-chart"
        type="button"
        aria-pressed={visible.value ? "true" : "false"}
        onClick={() => {
          if (
            !visible.value &&
            !(expert && info.value.get(player.mode.value)?.start)
          )
            current()
          visible.value = !visible.value
        }}
      >
        {visible.value ? "演奏画面へ" : "譜面俯瞰"}
      </button>
      {song.charts.has("expert") && (
        <details
          onToggle={async (e: Event) => {
            if ((e.currentTarget as HTMLDetailsElement).open)
              ai.value = await fetch("/api/arrange")
                .then((r) => r.json())
                .then((data) => data.ai)
                .catch(() => false)
          }}
        >
          <summary>
            EXPERT アレンジ <small>実験</small>
          </summary>
          <div class="arrange-controls">
            <div class="range-input">
              <input
                aria-label="開始小節"
                type="number"
                min="1"
                max={last}
                value={first.value}
                onInput={(e) => {
                  const n = (e.currentTarget as HTMLInputElement).valueAsNumber
                  if (Number.isInteger(n) && n >= 1 && n <= lastBar())
                    first.value = n
                }}
                onChange={(e) => {
                  const input = e.currentTarget as HTMLInputElement
                  first.value = Math.min(
                    lastBar(),
                    Math.max(1, Math.floor(input.valueAsNumber) || 1),
                  )
                  input.value = String(first.value)
                }}
              />
              <span>〜 {Math.min(last, first.value + 3)} 小節</span>
              <button type="button" onClick={current}>
                現在地
              </button>
            </div>
            <label>
              <input
                type="checkbox"
                checked={rolls.value}
                onChange={() => (rolls.value = !rolls.value)}
              />{" "}
              16分ロールを補完
            </label>
            <label>
              <input
                type="checkbox"
                disabled={tooShort}
                checked={full.value}
                onChange={() => (full.value = !full.value)}
              />{" "}
              パターン強化を全曲に適用
            </label>
            <button
              type="button"
              disabled={disabled || tooShort || (!full.value && short)}
              onClick={() => generate(pattern)}
            >
              パターン強化を生成
            </button>
            <button
              type="button"
              disabled={disabled || !ai.value || short}
              onClick={() => generate(model)}
            >
              AIアレンジを生成
            </button>
            <small>
              {tooShort
                ? "4小節以上の曲で利用できます。"
                : short
                  ? "開始位置を4小節分確保してください。"
                  : ai.value
                    ? "AI は4小節のリズムと配置候補を OpenCode Go に送信します。"
                    : "AI はサーバーにキー設定が必要です。"}
            </small>
          </div>
        </details>
      )}
      {player.variants.value.size > 0 && (
        <div class="variants">
          {["標準", ...player.variants.value.keys()].map((mode) => (
            <button
              type="button"
              disabled={disabled}
              aria-pressed={
                expert && player.mode.value === mode ? "true" : "false"
              }
              onClick={() => {
                player.useArrangement(mode)
                focus(mode)
              }}
            >
              {mode}
            </button>
          ))}
          {expert && <small>{info.value.get(player.mode.value)?.label}</small>}
        </div>
      )}
    </div>
  )
}
