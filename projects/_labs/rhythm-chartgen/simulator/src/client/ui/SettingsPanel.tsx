import type { Child } from "hono/jsx"
import type { Signal } from "hono/jsx/signal"
import { settings } from "../settings"
import { HI_SPEED, travelMs } from "../stage/hiSpeed"
import { formatSigned } from "./format"

export function SettingsPanel({ trial = false }: { trial?: boolean }) {
  return (
    <section class="settings" aria-label="設定">
      <Group title="音">
        <Switch
          label="クラップ音"
          note={trial ? "左の譜面に合わせて鳴らす" : "ノーツの位置で鳴らす"}
          state={settings.clap}
        />
        <Choice
          label="音の種類"
          name="clap-sound"
          state={settings.clapSound}
          options={[
            ["clap", "拍手"],
            ["click", "クリック"],
            ["wood", "ウッド"],
            ["hat", "ハット"],
          ]}
        />
        <Slider
          label="クラップ音量"
          state={settings.clapVolume}
          min={0}
          max={1.5}
          step={0.05}
          show={(v) => `${Math.round(v * 100)}%`}
        />
        <Slider
          label="全体の音量"
          state={settings.volume}
          min={0}
          max={1}
          step={0.05}
          show={(v) => `${Math.round(v * 100)}%`}
        />
      </Group>
      <Group title="プレイ">
        <Choice
          label="再生前の待ち"
          name="wait-beats"
          state={settings.waitBeats}
          options={[
            [0, "なし"],
            [2, "2拍"],
            [4, "4拍"],
            [8, "8拍"],
          ]}
        />
        <div class="touch-only">
          <Slider
            label="ハイスピード"
            state={settings.hiSpeed}
            min={HI_SPEED.min}
            max={HI_SPEED.max}
            step={HI_SPEED.step}
            show={(v) => `${v.toFixed(1)}（${travelMs(v).toFixed(0)} ms）`}
          />
        </div>
        <Slider
          label="再生速度"
          state={settings.rate}
          min={0.5}
          max={1.5}
          step={0.05}
          show={(v) => `${v.toFixed(2)} 倍`}
        />
        <Slider
          label="判定タイミング"
          state={settings.offset}
          min={-200}
          max={200}
          step={1}
          show={(v) =>
            `${formatSigned(v)} ms${v === 0 ? "" : v > 0 ? "（遅め）" : "（早め）"}`
          }
        />
      </Group>
      <Group title="表示">
        {trial && (
          <Choice
            label="俯瞰譜面の向き"
            name="overview-direction"
            state={settings.overviewDirection}
            options={[
              ["up", "下から上"],
              ["down", "上から下"],
            ]}
          />
        )}
        <Choice
          label="ノーツの色"
          name="note-colors"
          state={settings.noteColors}
          options={[
            ["lane", "レーン"],
            ["rhythm", "拍"],
          ]}
        />
        <Switch
          label="ノーツエフェクト"
          note="判定ライン付近の演出"
          state={settings.noteEffects}
        />
        <Switch label="背景の演出" state={settings.wall} />
      </Group>
      <details class="keys">
        <summary>詳細</summary>
        <Switch
          label="検出した発音"
          note="譜面にしなかった候補も左に並べる"
          state={settings.events}
        />
        <Switch
          label="性能を表示"
          note="FPS・描画時間・音の遅れ"
          state={settings.meter}
        />
      </details>
      <Keys />
    </section>
  )
}

function Group({ title, children }: { title: string; children: Child }) {
  return (
    <section class="setting-group">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

export function Choice<T extends string | number>({
  label,
  name,
  state,
  options,
}: {
  label: string
  name: string
  state: Signal<T>
  options: [value: T, label: string][]
}) {
  return (
    <fieldset class="field choice-field">
      <legend>{label}</legend>
      <div class="choices">
        {options.map(([value, text]) => (
          <label key={value} onClick={blurAfterMouseClick}>
            <input
              type="radio"
              name={name}
              value={value}
              checked={state.value === value}
              onChange={() => (state.value = value)}
            />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function blurAfterMouseClick(event: MouseEvent) {
  // label 経由のクリックは mousedown の preventDefault ではラジオへのフォーカス移動を防げない
  if (event.detail === 0) return
  const control = (event.currentTarget as HTMLLabelElement).control
  if (control) queueMicrotask(() => control.blur())
}

function Switch({
  label,
  note,
  state,
}: {
  label: string
  note?: string
  state: Signal<boolean>
}) {
  return (
    <label class="field switch">
      <span>
        {label}
        {note && <small>{note}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={state.value}
        onChange={(event: Event) =>
          (state.value = (event.target as HTMLInputElement).checked)
        }
      />
    </label>
  )
}

type SliderProps = {
  label: string
  state: Signal<number>
  min: number
  max: number
  step: number
  show: (value: number) => string
}

function Slider({ label, state, min, max, step, show }: SliderProps) {
  return (
    <label class="field slider">
      <span>
        {label}
        <output>{show(state.value)}</output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={state.value}
        aria-valuetext={show(state.value)}
        onInput={(event: Event) =>
          (state.value = Number((event.target as HTMLInputElement).value))
        }
      />
    </label>
  )
}

const KEYS = [
  ["D F J K", "叩く（自動演奏を切ったとき）"],
  ["A", "自動演奏"],
  ["Space", "再生 / 停止"],
  ["← →", "1 拍ずつ移動（Shift で 4 拍）"],
  ["↑ ↓", "ハイスピード（Shift で細かく）"],
  ["Home", "先頭へ"],
  ["1 2 3", "難易度"],
  ["[ ]", "ループの始め / 終わり（Esc で解除）"],
  ["ホイール", "譜面の上で前後に送る"],
] as const

function Keys() {
  return (
    <details class="keys">
      <summary>キー操作</summary>
      <dl>
        {KEYS.map(([key, action]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{action}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}
