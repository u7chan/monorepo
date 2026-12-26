import { signal } from "hono/jsx/signal"
import {
  AUDIO_EXTENSIONS,
  type BuildOptions,
  type Master,
  parseMaster,
} from "../../shared/contract"
import { player } from "../player"
import { CloseIcon } from "./icons"
import {
  BusyBanner,
  busy,
  closeDialog,
  createDemoSong,
  dialog,
  importAudio,
  noticeError,
  rebuildSong,
  removeSong,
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
const rebuildMaster = signal<Master | undefined>(undefined)
const loadingMaster = signal(false)

let masterRequest = 0

function applyMasterToForm(master: Master | undefined) {
  rebuildMaster.value = master
  const manualBpm = master?.analysis?.settings?.bpm
  const manualOffset = master?.analysis?.settings?.offsetMs
  bpmInput.value = manualBpm != null ? String(manualBpm) : ""
  offsetInput.value = manualOffset != null ? String(manualOffset) : ""
  const sig = master?.timing.timeSignature
  timeSignatureInput.value = sig ? `${sig[0]}/${sig[1]}` : "4/4"
}

dialog.subscribe((state) => {
  masterRequest++
  formError.value = undefined
  loadingMaster.value = false
  rebuildMaster.value = undefined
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
  seedInput.value = String(state.song.seed ?? "")
  const loaded =
    player.song.value?.summary.id === state.song.id
      ? player.song.value.master
      : undefined
  if (loaded) {
    applyMasterToForm(loaded)
    return
  }

  // 別曲を選択したまま再生成を開いたときも、対象曲の master.json から現在設定を復元する
  applyMasterToForm(undefined)
  const request = masterRequest
  loadingMaster.value = true
  void fetch(`/songs/${encodeURIComponent(state.song.id)}/master.json`)
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`設定を読み込めませんでした（${response.status}）`)
      }
      return parseMaster(await response.json())
    })
    .then((master) => {
      if (request !== masterRequest) return
      applyMasterToForm(master)
    })
    .catch((error) => {
      if (request !== masterRequest) return
      console.error(error)
      formError.value =
        error instanceof Error
          ? error.message
          : "現在の設定を読み込めませんでした"
    })
    .finally(() => {
      if (request === masterRequest) loadingMaster.value = false
    })
})

// コンポーネント内で定義すると再描画ごとに ref が差し替わり、dialog が close/showModal されてフォーカスが外れる
function mountDialog(el: HTMLDialogElement) {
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

export function SongDialog() {
  const state = dialog.value
  if (!state) return null
  const isBusy = busy.value !== undefined
  const isDisabled = isBusy || loadingMaster.value
  const currentMaster = rebuildMaster.value
  const errorMessage = formError.value ?? noticeError.value

  const onBackdropClick = (event: MouseEvent) => {
    if (event.target === event.currentTarget && !busy.value) closeDialog()
  }

  const onFilePick = (event: Event) => {
    const file = (event.target as HTMLInputElement).files?.[0]
    if (!file) return
    selectedFile.value = file
    if (!nameInput.value.trim()) nameInput.value = stripExt(file.name)
    formError.value = undefined
    noticeError.value = undefined
  }

  const onSubmit = (event: Event) => {
    event.preventDefault()
    if (busy.value || loadingMaster.value) return
    formError.value = undefined
    noticeError.value = undefined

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
    <dialog
      ref={mountDialog}
      class="modal"
      aria-labelledby="song-dialog-title"
      onClick={onBackdropClick}
    >
      <form class="modal-body" onSubmit={onSubmit}>
        <header class="modal-header">
          <h2 id="song-dialog-title">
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
            <CloseIcon />
          </button>
        </header>

        {state.mode === "import" ? (
          <>
            <label class="file-picker">
              <input
                type="file"
                accept={ACCEPT_AUDIO}
                disabled={isDisabled}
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
                disabled={isDisabled}
                onInput={(e: Event) =>
                  (nameInput.value = (e.target as HTMLInputElement).value)
                }
              />
            </label>

            <details class="advanced">
              <summary>詳細設定（BPM / オフセット / 拍子 / 配置）</summary>
              <OptionFields isDisabled={isDisabled} />
            </details>
          </>
        ) : (
          <>
            <p class="modal-hint">
              {loadingMaster.value ? (
                "現在の設定を読み込み中…"
              ) : (
                <>
                  現在の譜面を上書きします。BPM
                  とオフセットは、空欄なら自動推定します。
                  {currentMaster && (
                    <>
                      {" "}
                      現在: BPM{" "}
                      {Math.round(currentMaster.timing.tempoMap[0]!.bpm * 10) /
                        10}
                      {" / "}小節頭 {Math.round(currentMaster.audio.offsetMs)}{" "}
                      ms
                    </>
                  )}
                </>
              )}
            </p>
            <OptionFields
              isDisabled={isDisabled}
              bpmPlaceholder={String(Math.round(state.song.bpm * 10) / 10)}
              offsetPlaceholder={
                currentMaster
                  ? String(Math.round(currentMaster.audio.offsetMs))
                  : undefined
              }
            />
          </>
        )}

        {errorMessage && (
          <p class="form-error" role="alert">
            {errorMessage}
          </p>
        )}
        <BusyBanner />

        <footer class="modal-footer">
          {state.mode === "import" && (
            <button
              type="button"
              class="ghost-btn"
              disabled={isDisabled}
              onClick={() => {
                formError.value = undefined
                noticeError.value = undefined
                void createDemoSong()
              }}
            >
              デモ曲を作成
            </button>
          )}
          {state.mode === "rebuild" && (
            <button
              type="button"
              class="ghost-btn danger"
              disabled={isBusy}
              onClick={() => void removeSong(state.song)}
            >
              曲を削除
            </button>
          )}
          <div class="modal-actions">
            <button type="button" disabled={isBusy} onClick={closeDialog}>
              キャンセル
            </button>
            <button type="submit" class="primary-action" disabled={isDisabled}>
              {state.mode === "import" ? "取り込む" : "再生成"}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}

function OptionFields({
  isDisabled,
  bpmPlaceholder,
  offsetPlaceholder,
}: {
  isDisabled: boolean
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
          disabled={isDisabled}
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
          disabled={isDisabled}
          onInput={(e: Event) =>
            (offsetInput.value = (e.target as HTMLInputElement).value)
          }
        />
      </label>
      <label class="form-field">
        <span>拍子</span>
        <select
          value={timeSignatureInput.value}
          disabled={isDisabled}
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
        <span>配置パターン番号（Seed）</span>
        <input
          type="number"
          step="1"
          placeholder="0"
          value={seedInput.value}
          disabled={isDisabled}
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
      return { error: "配置パターン番号（Seed）は整数で指定してください" }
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
