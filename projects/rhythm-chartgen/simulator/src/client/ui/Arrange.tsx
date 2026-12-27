import { signal } from "hono/jsx/signal"
import { arrangementRanges } from "../../shared/ranges"
import { parseChart } from "../../shared/contract"
import { lastPlayableBar } from "../../shared/pair"
import { sameTiming } from "../../shared/timeline"
import { saveJson } from "../download"
import { player } from "../player"
import { interrupted, savedModes } from "../unsaved"
import { chartFileName } from "./format"
import { Overview } from "./Overview"
import { CloseIcon } from "./icons"
import { busy, noticeError } from "./Library"
import { Choice } from "./SettingsPanel"

const span = signal(4)
const visible = signal(false)
const first = signal(1)
const ai = signal<boolean | undefined>(undefined)
const method = signal<"pattern" | "ai">("pattern")
export const sidePanel = signal<"play" | "arrange">("play")
const sheet = matchMedia("(width <= 900px), (height <= 500px)")
const rolls = signal(true)
const full = signal(true)
const instruction = signal("")
const progress = signal(0)
const running = signal<AbortController | undefined>(undefined)
const unconfirmed = signal(new Set<string>())
const pending = signal<ReturnType<typeof createJob> | undefined>(undefined)
pending.subscribe((job) => (interrupted.value = !!job))

function createJob(mode: string) {
  const start = full.value ? 0 : first.value
  const ranges: [number, number][] = start
    ? [[start, start + 3]]
    : arrangementRanges(lastBar())
  return {
    mode,
    start,
    ranges,
    index: 0,
    includeRolls: rolls.value,
    prompt: mode === model ? instruction.value.trim() : "",
    source: player.mode.value,
    chart: player.song.value!.charts.get("expert")!.chart,
    restored: 0,
    fallback: 0,
    calls: 0,
  }
}
const info = signal(new Map<string, { start: number; label: string }>())
const pattern = "繰り返し変化"
const model = "AIアレンジ"

player.original.subscribe(() => {
  running.value?.abort()
  pending.value = undefined
  unconfirmed.value = new Set()
  instruction.value = ""
  player.comparison.value = "標準"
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
      bars={[first.value, Math.min(lastBar(), first.value + span.value - 1)]}
      span={span}
      move={move}
    />
  )
}

async function generate(job: ReturnType<typeof createJob>) {
  const song = player.original.value
  if (!song || busy.value) return
  const { mode, start, includeRolls, ranges } = job
  const controller = new AbortController()
  running.value = controller
  pending.value = job
  noticeError.value = undefined
  busy.value = mode + "を生成中…"
  progress.value = start ? 0 : ranges[job.index]![0] - 1
  try {
    for (; job.index < ranges.length; job.index++) {
      const [from, to] = ranges[job.index]!
      const response = await fetch(
        "/api/songs/" + encodeURIComponent(song.summary.id) + "/arrange",
        {
          method: "POST",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            "X-Chartgen": "arrange",
          },
          body: JSON.stringify({
            mode: mode === pattern ? "pattern" : "ai",
            start: from,
            end: start ? undefined : to,
            notes: job.chart.notes,
            instruction: job.prompt,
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
      controller.signal.throwIfAborted()
      job.chart = chart
      job.restored += data.restored
      job.calls += data.calls
      job.fallback += data.fallback
      progress.value = start ? 4 : to
    }
    pending.value = undefined
    const name = mode + " " + (info.value.size + 1)
    const range = start ? start + "〜" + (start + 3) + "小節" : "全曲"
    info.value = new Map(info.value).set(name, {
      start,
      label: [
        job.source + " → " + range,
        job.prompt,
        includeRolls ? "連打の補完 " + job.restored + "箇所" : "",
        mode === model ? "AI " + job.calls + "回" : "",
        job.fallback ? "基本配置 " + job.fallback + "区間" : "",
      ]
        .filter(Boolean)
        .join(" ・ "),
    })
    player.comparison.value = job.source
    player.useArrangement(name, job.chart)
    if (mode === model) instruction.value = ""
    focus(name)
    visible.value = true
    if (sheet.matches) sidePanel.value = "play"
  } catch (error) {
    if (controller.signal.aborted) return
    noticeError.value =
      error instanceof Error ? error.message : "生成に失敗しました"
  } finally {
    running.value = undefined
    busy.value = undefined
  }
}

async function save() {
  const song = player.song.value
  const original = player.original.value
  const chart = song?.charts.get("expert")?.chart
  if (!song || !chart) return
  const mode = player.mode.value
  noticeError.value = undefined
  try {
    const result = await saveJson(chartFileName(song.summary.id, mode), chart)
    if (original !== player.original.value) return
    if (result === "saved") markSaved(mode)
    if (result === "unknown")
      unconfirmed.value = new Set(unconfirmed.value).add(mode)
  } catch (error) {
    console.error(error)
    noticeError.value = "JSON を保存できませんでした"
  }
}

function markSaved(mode: string) {
  savedModes.value = new Set(savedModes.value).add(mode)
  unconfirmed.value = new Set(
    [...unconfirmed.value].filter((name) => name !== mode),
  )
}

function discardJob() {
  if (
    window.confirm(
      "中断した処理を破棄しますか？生成が済んだ区間も消え、再開できなくなります。",
    )
  )
    pending.value = undefined
}

function focus(mode: string) {
  const entry = info.value.get(mode)
  if (!entry) {
    player.clearLoop()
    return
  }
  if (!entry.start) {
    current()
    player.clearLoop()
    return
  }
  span.value = 4
  first.value = entry.start
  player.focusBars([entry.start, entry.start + 3])
}

export function openArrange() {
  sidePanel.value = "arrange"
  void fetch("/api/arrange")
    .then((r) => r.json())
    .then((data) => (ai.value = data.ai))
    .catch(() => (ai.value = false))
}

function showOverview() {
  if (visible.value) return
  const arranged =
    player.difficulty.value === "expert" &&
    info.value.get(player.mode.value)?.start
  if (!arranged) current()
  visible.value = true
}

export function ViewSwitch() {
  if (!player.song.value) return null
  const arranging = sidePanel.value === "arrange"
  return (
    <div class="view-switch">
      <div class="segmented" role="group" aria-label="中央の表示">
        <button
          type="button"
          aria-pressed={`${!visible.value}`}
          onClick={() => (visible.value = false)}
        >
          演奏
        </button>
        <button
          type="button"
          aria-pressed={`${visible.value}`}
          onClick={showOverview}
        >
          譜面俯瞰
        </button>
      </div>
      <button
        type="button"
        class="sheet-only"
        aria-expanded={`${arranging}`}
        onClick={() => (arranging ? (sidePanel.value = "play") : openArrange())}
      >
        アレンジ
      </button>
    </div>
  )
}

export function Arrange() {
  const song = player.song.value
  return (
    <section class="arrange" aria-label="EXPERT アレンジ">
      <header>
        <h2>
          EXPERT アレンジ <small>実験</small>
        </h2>
        <button
          type="button"
          class="icon-btn sheet-only"
          aria-label="アレンジを閉じる"
          onClick={() => (sidePanel.value = "play")}
        >
          <CloseIcon />
        </button>
      </header>
      {player.mode.value === "JSON" ? (
        <p class="arrange-note">標準の難易度を選ぶとアレンジに戻れます。</p>
      ) : song?.charts.has("expert") ? (
        <ArrangeForm />
      ) : (
        <p class="arrange-note">EXPERT の譜面がある曲を選ぶと使えます。</p>
      )}
    </section>
  )
}

function ArrangeForm() {
  const disabled = !!busy.value || !!player.loading.value
  const last = lastBar()
  const tooShort = last < 4
  const short = !full.value && first.value + 3 > last
  const job = pending.value
  const total = job?.start ? 4 : (job?.ranges.at(-1)?.[1] ?? last)
  const expert = player.difficulty.value === "expert"
  const useAi = method.value === "ai"
  const problem = tooShort
    ? "4小節以上の曲で利用できます。"
    : short
      ? "開始位置を4小節分確保してください。"
      : undefined
  return (
    <>
      <fieldset class="arrange-controls" disabled={!!job}>
        <Choice
          label="方式"
          name="arrange-method"
          state={method}
          options={[
            ["pattern", pattern],
            ["ai", "AI"],
          ]}
        />
        {useAi ? (
          <AiInstruction />
        ) : (
          <small>同じリズムの繰り返しを、1回おきに左右反転します。</small>
        )}
        <label>
          <input
            type="checkbox"
            checked={full.value}
            onChange={() => (full.value = !full.value)}
          />
          全曲に適用
        </label>
        {!full.value && (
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
        )}
        <label>
          <input
            type="checkbox"
            checked={rolls.value}
            onChange={() => (rolls.value = !rolls.value)}
          />{" "}
          抜けた16分連打を補う
        </label>
        <small>アレンジ元：{player.mode.value}</small>
        {problem && <small>{problem}</small>}
        <button
          class="generate"
          type="button"
          disabled={disabled || !!problem || (useAi && !ai.value)}
          onClick={() => generate(createJob(useAi ? model : pattern))}
        >
          {useAi ? "AIアレンジを生成" : "繰り返しに変化をつける"}
        </button>
      </fieldset>
      {job && (
        <div class="job" role="status">
          <span>
            {running.value ? "処理中" : "一時停止"}　{progress.value} / {total}{" "}
            小節
          </span>
          <progress value={progress.value} max={total} />
          {running.value ? (
            <button onClick={() => running.value?.abort()}>中止</button>
          ) : (
            <>
              <small>
                {job.source} → {job.mode}　{job.prompt}
              </small>
              <button disabled={disabled} onClick={() => generate(job)}>
                続きから再開
              </button>
              <button disabled={disabled} onClick={discardJob}>
                中断した処理を破棄
              </button>
            </>
          )}
        </div>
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
                if (mode === player.comparison.value)
                  player.comparison.value = player.mode.value
                player.useArrangement(mode)
                focus(mode)
              }}
            >
              {mode}
            </button>
          ))}
          {expert && <small>{info.value.get(player.mode.value)?.label}</small>}
          {expert && player.variants.value.has(player.mode.value) && (
            <button type="button" class="save-chart" onClick={save}>
              {savedModes.value.has(player.mode.value)
                ? "もう一度 JSON を保存"
                : "JSON を保存"}
            </button>
          )}
          {expert && unconfirmed.value.has(player.mode.value) && (
            <div class="save-check">
              <small>ファイルを保存できたか確認してください。</small>
              <button
                type="button"
                onClick={() => markSaved(player.mode.value)}
              >
                保存できた
              </button>
            </div>
          )}
          <small>
            保存していないアレンジは、曲の切り替えや再読み込みで消えます。
          </small>
        </div>
      )}
    </>
  )
}

function AiInstruction() {
  if (ai.value === undefined) return <small>AI の設定を確認中…</small>
  if (!ai.value)
    return (
      <small>
        AI は未設定です。サーバーに OPENCODE_API_KEY を設定すると使えます。
      </small>
    )
  return (
    <>
      <textarea
        aria-label="AIへの指示"
        rows={3}
        maxLength={1000}
        placeholder="AIへの指示（任意）例：後半は階段を増やす"
        value={instruction.value}
        onInput={(e) =>
          (instruction.value = (e.currentTarget as HTMLTextAreaElement).value)
        }
      />
      <div class="presets">
        {["左右交互", "階段多め", "同時押し多め", "打数を減らす"].map(
          (text) => (
            <button
              type="button"
              onClick={() =>
                (instruction.value = [instruction.value, text]
                  .filter(Boolean)
                  .join("、")
                  .slice(0, 1000))
              }
            >
              {text}
            </button>
          ),
        )}
      </div>
      <small>
        指示・打数・配置候補などを区間ごとに OpenCode Go
        に送信します。機密情報は入力しないでください。
      </small>
    </>
  )
}
