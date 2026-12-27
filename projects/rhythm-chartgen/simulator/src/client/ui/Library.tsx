import { readChart } from "../importChart"
import { signal } from "hono/jsx/signal"
import {
  AUDIO_EXTENSIONS,
  type BuildOptions,
  DIFFICULTIES,
  type SongSummary,
} from "../../shared/contract"
import { player } from "../player"
import { confirmDiscard, discardNotice } from "../unsaved"
import { formatElapsed, formatTime } from "./format"
import { CloseIcon, PlusIcon, SlidersIcon } from "./icons"

const ACCEPT_AUDIO = [...AUDIO_EXTENSIONS, "audio/*"].join(",")

export const songs = signal<SongSummary[] | undefined>(undefined)
const failed = signal(false)
export const busy = signal<string | undefined>(undefined)
const busyElapsed = signal("0.0s")
let busyTimer: ReturnType<typeof setInterval> | undefined

busy.subscribe((label) => {
  if (busyTimer !== undefined) {
    clearInterval(busyTimer)
    busyTimer = undefined
  }
  if (!label) return
  const startedAt = performance.now()
  busyElapsed.value = formatElapsed(0)
  busyTimer = setInterval(() => {
    busyElapsed.value = formatElapsed(performance.now() - startedAt)
  }, 100)
})

export function BusyBanner() {
  const label = busy.value
  if (!label) return null
  return (
    <p class="busy-banner">
      <span class="busy-label" role="status">
        {label}
      </span>
      <time class="busy-elapsed" aria-label="経過時間">
        {busyElapsed}
      </time>
    </p>
  )
}
export const noticeError = signal<string | undefined>(undefined)
export const dragging = signal(false)

export type DialogState =
  { mode: "import"; file?: File } | { mode: "rebuild"; song: SongSummary }

export const dialog = signal<DialogState | undefined>(undefined)

export async function loadSongs(selectId?: string) {
  try {
    const response = await fetch("/api/songs")
    if (!response.ok)
      throw new Error(`曲の一覧を取得できませんでした（${response.status}）`)
    failed.value = false
    const list = (await response.json()) as SongSummary[]
    songs.value = list
    const current = player.song.value?.summary.id
    // 別のタブで消された曲でも、読み替えると未保存のアレンジを保存できなくなる
    if (
      !selectId &&
      discardNotice() &&
      !list.some((item) => item.id === current)
    )
      return
    const target = selectId
      ? list.find((item) => item.id === selectId)
      : (list.find((item) => item.id === player.song.value?.summary.id) ??
        list[0])
    if (target) {
      if (selectId || target.id !== player.song.value?.summary.id) {
        await player.load(target)
      }
    } else {
      player.unload()
    }
  } catch (error) {
    console.error(error)
    failed.value = true
  }
}

export function openImportDialog(file?: File) {
  noticeError.value = undefined
  dialog.value = { mode: "import", file }
}

export function openRebuildDialog(song: SongSummary) {
  noticeError.value = undefined
  dialog.value = { mode: "rebuild", song }
}

export function closeDialog() {
  noticeError.value = undefined
  dialog.value = undefined
}

export async function importAudio(
  file: File,
  extra: { name?: string; options?: BuildOptions } = {},
) {
  if (busy.value || !confirmDiscard()) return false
  noticeError.value = undefined
  const label = extra.name?.trim() || file.name
  busy.value = `「${label}」を解析中…`
  try {
    const form = new FormData()
    form.set("audio", file)
    if (extra.name?.trim()) form.set("name", extra.name.trim())
    if (extra.options?.bpm !== undefined)
      form.set("bpm", String(extra.options.bpm))
    if (extra.options?.offsetMs !== undefined)
      form.set("offsetMs", String(extra.options.offsetMs))
    if (extra.options?.timeSignature)
      form.set("timeSignature", extra.options.timeSignature)
    if (extra.options?.seed !== undefined)
      form.set("seed", String(extra.options.seed))

    const response = await fetch("/api/songs", { method: "POST", body: form })
    const summary = await readJsonOrThrow<SongSummary>(
      response,
      "曲を取り込めませんでした",
    )
    dialog.value = undefined
    await loadSongs(summary.id)
    return true
  } catch (error) {
    noticeError.value = error instanceof Error ? error.message : String(error)
    return false
  } finally {
    busy.value = undefined
  }
}

export async function createDemoSong() {
  if (busy.value || !confirmDiscard()) return false
  noticeError.value = undefined
  busy.value = "デモ曲を作成中…"
  try {
    const response = await fetch("/api/songs/demo", { method: "POST" })
    const summary = await readJsonOrThrow<SongSummary>(
      response,
      "デモ曲を作成できませんでした",
    )
    dialog.value = undefined
    await loadSongs(summary.id)
    return true
  } catch (error) {
    noticeError.value = error instanceof Error ? error.message : String(error)
    return false
  } finally {
    busy.value = undefined
  }
}

export async function rebuildSong(id: string, options: BuildOptions) {
  if (busy.value || !confirmDiscard()) return false
  noticeError.value = undefined
  busy.value = `「${id}」を再生成中…`
  try {
    const response = await fetch(
      `/api/songs/${encodeURIComponent(id)}/rebuild`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(options),
      },
    )
    const summary = await readJsonOrThrow<SongSummary>(
      response,
      "譜面を再生成できませんでした",
    )
    dialog.value = undefined
    await loadSongs(summary.id)
    return true
  } catch (error) {
    noticeError.value = error instanceof Error ? error.message : String(error)
    return false
  } finally {
    busy.value = undefined
  }
}

export async function removeSong(song: SongSummary) {
  if (busy.value) return
  const lost =
    player.song.value?.summary.id === song.id ? (discardNotice() ?? "") : ""
  if (
    !window.confirm(
      `「${song.id}」の音源と譜面を削除しますか？元に戻せません。${lost}`,
    )
  )
    return
  noticeError.value = undefined
  busy.value = `「${song.id}」を削除中…`
  try {
    const response = await fetch(`/api/songs/${encodeURIComponent(song.id)}`, {
      method: "DELETE",
    })
    if (!response.ok) {
      await readJsonOrThrow(response, "曲を削除できませんでした")
    }
    const wasCurrent = player.song.value?.summary.id === song.id
    if (wasCurrent) player.unload()
    dialog.value = undefined
    await loadSongs()
  } catch (error) {
    noticeError.value = error instanceof Error ? error.message : String(error)
  } finally {
    busy.value = undefined
  }
}

let dragDepth = 0

export function listenFileDrop() {
  const hasFiles = (event: DragEvent) =>
    event.dataTransfer?.types.includes("Files") ?? false

  const onDragEnter = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragDepth++
    dragging.value = true
  }
  const onDragOver = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"
  }
  const onDragLeave = (event: DragEvent) => {
    if (!hasFiles(event)) return
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) dragging.value = false
  }
  const onDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragDepth = 0
    dragging.value = false
    const file = event.dataTransfer?.files[0]
    if (!file) return
    if (dialog.value?.mode === "import") {
      dialog.value = { mode: "import", file }
      return
    }
    if (!dialog.value) void importAudio(file)
  }

  window.addEventListener("dragenter", onDragEnter)
  window.addEventListener("dragover", onDragOver)
  window.addEventListener("dragleave", onDragLeave)
  window.addEventListener("drop", onDrop)
  return () => {
    window.removeEventListener("dragenter", onDragEnter)
    window.removeEventListener("dragover", onDragOver)
    window.removeEventListener("dragleave", onDragLeave)
    window.removeEventListener("drop", onDrop)
  }
}

export function DropOverlay() {
  if (!dragging.value) return null
  return (
    <div class="drop-overlay" aria-hidden="true">
      <div>
        <strong>音声ファイルをドロップして取り込む</strong>
        <span>WAV / FLAC / OGG / MP3 に対応</span>
      </div>
    </div>
  )
}

export function Library({ children }: { children: import("hono/jsx").Child }) {
  const isBusy = busy.value !== undefined
  return (
    <aside class="library" aria-label="曲と難易度">
      <header>
        <h1>
          rhythm<b>chartgen</b>
        </h1>
        <p>譜面シミュレーター</p>
      </header>
      <div class="library-actions">
        <button
          type="button"
          class="add-song"
          disabled={isBusy}
          onClick={() => openImportDialog()}
        >
          <PlusIcon />
          <span>曲を追加</span>
        </button>
      </div>
      <BusyBanner />
      {noticeError.value && (
        <div class="error-banner" role="alert">
          <span>{noticeError.value}</span>
          <button
            type="button"
            class="icon-btn"
            aria-label="エラーを閉じる"
            onClick={() => (noticeError.value = undefined)}
          >
            <CloseIcon />
          </button>
        </div>
      )}
      <Songs />
      {player.song.value && (
        <button
          type="button"
          onClick={() => {
            const id = player.song.value?.summary.id
            player.pause()
            if (id)
              window.open(
                "/melody/?song=" + encodeURIComponent(id),
                "_blank",
                "noopener",
              )
          }}
        >
          主旋律を比較 ↗
        </button>
      )}
      {children}
      <Difficulties />
      <ChartImport />
    </aside>
  )
}

function Songs() {
  if (failed.value)
    return (
      <p class="notice" role="alert">
        曲の一覧を取得できませんでした。サーバーが動いているか確認してください。
      </p>
    )
  if (songs.value === undefined) return <p class="notice">読み込み中…</p>
  if (songs.value.length === 0) return <Empty />
  const current = player.loading.value ?? player.song.value?.summary.id
  const isBusy = busy.value !== undefined
  return (
    <ul class="songs">
      {songs.value.map((song) => {
        const active = song.id === current
        return (
          <li key={song.id} class={active ? "song-row active" : "song-row"}>
            <button
              type="button"
              class="song-select"
              aria-pressed={`${active}`}
              disabled={isBusy}
              onClick={() => {
                if (confirmDiscard()) void player.load(song)
              }}
            >
              <strong>{song.id}</strong>
              <span>
                BPM {Math.round(song.bpm * 10) / 10} ・{" "}
                {formatTime(song.durationMs)}
              </span>
            </button>
            <div class="song-actions">
              <button
                type="button"
                class="icon-btn"
                title="再生成・削除"
                aria-label={`${song.id} を再生成・削除`}
                disabled={isBusy}
                onClick={() => openRebuildDialog(song)}
              >
                <SlidersIcon />
              </button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function Empty() {
  const isBusy = busy.value !== undefined
  const onFileChange = (event: Event) => {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ""
    if (file) void importAudio(file)
  }
  return (
    <div class="empty-import">
      <label class={isBusy ? "dropzone disabled" : "dropzone"}>
        <input
          type="file"
          accept={ACCEPT_AUDIO}
          disabled={isBusy}
          onChange={onFileChange}
        />
        <strong>音声ファイルをドロップ</strong>
        <span>またはクリックして選択</span>
        <small>WAV / FLAC / OGG / MP3</small>
      </label>
      <button
        type="button"
        disabled={isBusy}
        onClick={() => void createDemoSong()}
      >
        デモ曲を作成して試す
      </button>
    </div>
  )
}

async function importChart(file: File) {
  const song = player.original.value
  if (!song || busy.value || player.loading.value) return
  noticeError.value = undefined
  busy.value = "譜面を読み込み中…"
  try {
    const chart = readChart(await file.text(), song.master)
    if (song === player.original.value) player.selectImport(chart)
  } catch (error) {
    noticeError.value =
      error instanceof Error ? error.message : "譜面を読み込めませんでした"
  } finally {
    busy.value = undefined
  }
}

function ChartImport() {
  if (!player.original.value) return null
  const chart = player.imported.value
  const disabled = !!busy.value || !!player.loading.value
  return (
    <div class="chart-import">
      {chart && (
        <button
          type="button"
          disabled={disabled}
          aria-pressed={`${player.mode.value === "JSON"}`}
          onClick={() => player.selectImport(chart)}
        >
          <strong>JSON · {chart.difficulty.toUpperCase()}</strong>
          <span>{chart.notes.length} ノーツ</span>
        </button>
      )}
      <input
        hidden
        id="chart-file"
        type="file"
        accept=".json,application/json"
        disabled={disabled}
        onChange={(event) => {
          const input = event.currentTarget as HTMLInputElement
          const file = input.files?.[0]
          input.value = ""
          if (file) void importChart(file)
        }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => document.getElementById("chart-file")?.click()}
      >
        譜面JSONを読み込む
      </button>
    </div>
  )
}

export function Difficulties() {
  const counts = player.song.value?.summary.noteCounts
  if (!counts) return null
  return (
    <div class="difficulties" role="group" aria-label="難易度">
      {DIFFICULTIES.map((difficulty) => (
        <button
          key={difficulty}
          type="button"
          class={difficulty}
          aria-pressed={`${player.mode.value !== "JSON" && difficulty === player.difficulty.value}`}
          disabled={counts[difficulty] === undefined}
          onClick={() => player.selectDifficulty(difficulty)}
        >
          <strong>{difficulty.toUpperCase()}</strong>
          <span>{counts[difficulty] ?? "–"} ノーツ</span>
        </button>
      ))}
    </div>
  )
}

async function readJsonOrThrow<T>(
  response: Response,
  fallback: string,
): Promise<T> {
  const text = await response.text()
  let parsed: unknown
  try {
    parsed = text ? JSON.parse(text) : undefined
  } catch {
    parsed = undefined
  }
  if (!response.ok) {
    const message =
      parsed &&
      typeof parsed === "object" &&
      "error" in parsed &&
      typeof (parsed as { error: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : `${fallback}（${response.status}）`
    throw new Error(message)
  }
  return parsed as T
}
