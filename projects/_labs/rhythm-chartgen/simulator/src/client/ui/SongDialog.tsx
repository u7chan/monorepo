import { signal } from "hono/jsx/signal"
import { AUDIO_EXTENSIONS, type BuildOptions } from "../../shared/contract"
import { player } from "../player"
import {
  busy,
  closeDialog,
  createDemoSong,
  dialog,
  importAudio,
  rebuildSong,
} from "./Library"

const ACCEPT_AUDIO = [...AUDIO_EXTENSIONS, "audio/*"].join(",")
const TIME_SIGNATURES = ["2/4", "3/4", "4/4", "5/4", "6/4", "7/4"] as const

const selectedFile = signal<File | undefined>(undefined)
const nameInput = signal("")
const bpmInput = signal("")
const offsetInput = signal("")
const timeSignatureInput = signal("4/4")
const seedInput = signal("")
const formError = signal<string | undefined>(undefined)

dialog.subscribe((state) => {
  formError.value = undefined
  if (!state) return
  if (state.mode === "import") {
    selectedFile.value = state.file
    nameInput.value = state.file ? stripExt(state.file.name) : ""
    bpmInput.value = ""
    offsetInput.value = ""
    timeSignatureInput.value = "4/4"
    seedInput.value = ""
    return
  }
  selectedFile.value = undefined
  nameInput.value = state.song.id
  const current =
    player.song.value?.summary.id === state.song.id
      ? player.song.value.master
      : undefined
  const manualBpm = current?.analysis?.settings?.bpm
  const manualOffset = current?.analysis?.settings?.offsetMs
  bpmInput.value = manualBpm != null ? String(manualBpm) : ""
  offsetInput.value = manualOffset != null ? String(manualOffset) : ""
  const sig = current?.timing.timeSignature
  timeSignatureInput.value = sig ? `${sig[0]}/${sig[1]}` : "4/4"
  seedInput.value = ""
})

export function SongDialog() {
  const state = dialog.value
  if (!state) return null
  const isBusy = busy.value !== undefined
  const currentMaster =
    state.mode === "rebuild" && player.song.value?.summary.id === state.song.id
      ? player.song.value.master
      : undefined

  const mount = (el: HTMLDialogElement) => {
    let active = true
    // hono/jsx/dom の ref は要素が Document へ接続される前に呼ばれることがある
    queueMicrotask(() => {
      if (active && el.isConnected && !el.open) el.showModal()
    })
    const onCancel = (event: Event) => {
      event.preventDefault()
      if (!busy.value) closeDialog()
    }
    el.addEventListener("cancel", onCancel)
    return () => {
      active = false
      el.removeEventListener("cancel", onCancel)
      if (el.open) el.close()
    }
  }

  const onBackdropClick = (event: MouseEvent) => {
    if (event.target === event.currentTarget && !busy.value) closeDialog()
  }

  const onFilePick = (event: Event) => {
    const file = (event.target as HTMLInputElement).files?.[0]
    if (!file) return
    selectedFile.value = file
    if (!nameInput.value.trim()) nameInput.value = stripExt(file.name)
    formError.value = undefined
  }

  const onSubmit = (event: Event) => {
    event.preventDefault()
    if (busy.value) return
    formError.value = undefined

    const parsed = parseFormOptions()
    if ("error" in parsed) {
      formError.value = parsed.error
      return
    }

    if (state.mode === "import") {
      const file = selectedFile.value
      if (!file) {
        formError.value = "音声ファイルを選択してください"
        return
      }
      void importAudio(file, {
        name: nameInput.value.trim() || undefined,
        options: parsed.options,
      })
      return
    }

    void rebuildSong(state.song.id, parsed.options)
  }

  return (
    <dialog ref={mount} class="modal" onClick={onBackdropClick}>
      <form class="modal-body" onSubmit={onSubmit}>
        <header class="modal-header">
          <h2>
            {state.mode === "import"
              ? "曲を追加"
              : `「${state.song.id}」を再生成`}
          </h2>
          <button
            type="button"
            class="icon-btn"
            aria-label="閉じる"
            disabled={isBusy}
            onClick={closeDialog}
          >
            ×
          </button>
        </header>

        {state.mode === "import" ? (
          <>
            <label class="file-picker">
              <input
                type="file"
                accept={ACCEPT_AUDIO}
                disabled={isBusy}
                onChange={onFilePick}
              />
              {selectedFile.value ? (
                <>
                  <strong>{selectedFile.value.name}</strong>
                  <span>
                    {formatBytes(selectedFile.value.size)} ・ 変更する
                  </span>
                </>
              ) : (
                <>
                  <strong>音声ファイルを選択（またはドロップ）</strong>
                  <span>WAV / FLAC / OGG / MP3</span>
                </>
              )}
            </label>

            <label class="form-field">
              <span>曲名（省略可）</span>
              <input
                type="text"
                placeholder="空欄ならファイル名を使用"
                value={nameInput.value}
                disabled={isBusy}
                onInput={(e: Event) =>
                  (nameInput.value = (e.target as HTMLInputElement).value)
                }
              />
            </label>

            <details class="advanced">
              <summary>詳細設定（BPM / オフセット / 拍子 / Seed）</summary>
              <OptionFields isBusy={isBusy} />
            </details>
          </>
        ) : (
          <>
            <p class="modal-hint">
              空欄の項目は自動推定します。
              {currentMaster && (
                <>
                  {" "}
                  現在: BPM{" "}
                  {Math.round(currentMaster.timing.tempoMap[0]!.bpm * 10) / 10}
                  {" / "}小節頭 {Math.round(currentMaster.audio.offsetMs)} ms
                </>
              )}
            </p>
            <OptionFields
              isBusy={isBusy}
              bpmPlaceholder={String(Math.round(state.song.bpm * 10) / 10)}
              offsetPlaceholder={
                currentMaster
                  ? String(Math.round(currentMaster.audio.offsetMs))
                  : undefined
              }
            />
          </>
        )}

        {formError.value && (
          <p class="form-error" role="alert">
            {formError.value}
          </p>
        )}
        {busy.value && (
          <p class="busy-banner" role="status">
            {busy.value}
          </p>
        )}

        <footer class="modal-footer">
          {state.mode === "import" && (
            <button
              type="button"
              class="ghost-btn"
              disabled={isBusy}
              onClick={() => void createDemoSong()}
            >
              デモ曲を作成
            </button>
          )}
          <div class="modal-actions">
            <button type="button" disabled={isBusy} onClick={closeDialog}>
              キャンセル
            </button>
            <button type="submit" class="primary-action" disabled={isBusy}>
              {state.mode === "import" ? "取り込む" : "再生成"}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}

function OptionFields({
  isBusy,
  bpmPlaceholder,
  offsetPlaceholder,
}: {
  isBusy: boolean
  bpmPlaceholder?: string
  offsetPlaceholder?: string
}) {
  return (
    <div class="option-grid">
      <label class="form-field">
        <span>BPM</span>
        <input
          type="number"
          step="any"
          min="20"
          max="400"
          placeholder={
            bpmPlaceholder ? `自動（現在 ${bpmPlaceholder}）` : "自動"
          }
          value={bpmInput.value}
          disabled={isBusy}
          onInput={(e: Event) =>
            (bpmInput.value = (e.target as HTMLInputElement).value)
          }
        />
      </label>
      <label class="form-field">
        <span>小節頭オフセット (ms)</span>
        <input
          type="number"
          step="any"
          placeholder={
            offsetPlaceholder ? `自動（現在 ${offsetPlaceholder}）` : "自動"
          }
          value={offsetInput.value}
          disabled={isBusy}
          onInput={(e: Event) =>
            (offsetInput.value = (e.target as HTMLInputElement).value)
          }
        />
      </label>
      <label class="form-field">
        <span>拍子</span>
        <select
          value={timeSignatureInput.value}
          disabled={isBusy}
          onChange={(e: Event) =>
            (timeSignatureInput.value = (e.target as HTMLSelectElement).value)
          }
        >
          {TIME_SIGNATURES.map((sig) => (
            <option key={sig} value={sig}>
              {sig}
            </option>
          ))}
        </select>
      </label>
      <label class="form-field">
        <span>配置 Seed</span>
        <input
          type="number"
          step="1"
          placeholder="0"
          value={seedInput.value}
          disabled={isBusy}
          onInput={(e: Event) =>
            (seedInput.value = (e.target as HTMLInputElement).value)
          }
        />
      </label>
    </div>
  )
}

function parseFormOptions(): { options: BuildOptions } | { error: string } {
  const options: BuildOptions = {}

  if (bpmInput.value.trim()) {
    const bpm = Number(bpmInput.value)
    if (!Number.isFinite(bpm) || bpm < 20 || bpm > 400) {
      return { error: "BPM は 20〜400 の数値で指定してください" }
    }
    options.bpm = bpm
  }

  if (offsetInput.value.trim()) {
    const offsetMs = Number(offsetInput.value)
    if (!Number.isFinite(offsetMs)) {
      return { error: "小節頭オフセットには数値を指定してください" }
    }
    options.offsetMs = offsetMs
  }

  if (timeSignatureInput.value && timeSignatureInput.value !== "4/4") {
    options.timeSignature = timeSignatureInput.value
  }

  if (seedInput.value.trim()) {
    const seed = Number(seedInput.value)
    if (!Number.isInteger(seed)) {
      return { error: "配置 Seed は整数で指定してください" }
    }
    options.seed = seed
  }

  return { options }
}

function stripExt(name: string) {
  const index = name.lastIndexOf(".")
  return index > 0 ? name.slice(0, index) : name
}

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
