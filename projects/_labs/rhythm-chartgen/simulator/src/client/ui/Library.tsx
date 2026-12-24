import { signal } from "hono/jsx/signal"
import { DIFFICULTIES, type SongSummary } from "../../shared/contract"
import { player } from "../player"
import { formatTime } from "./format"

const songs = signal<SongSummary[] | undefined>(undefined)
const failed = signal(false)

export async function loadSongs() {
  try {
    const response = await fetch("/api/songs")
    if (!response.ok)
      throw new Error(`曲の一覧を取得できませんでした（${response.status}）`)
    songs.value = (await response.json()) as SongSummary[]
    const [first] = songs.value
    if (first) await player.load(first)
  } catch (error) {
    console.error(error)
    failed.value = true
  }
}

export function Library() {
  return (
    <aside class="library" aria-label="曲と難易度">
      <header>
        <h1>
          rhythm<b>chartgen</b>
        </h1>
        <p>譜面シミュレーター</p>
      </header>
      <Songs />
      <Difficulties />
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
  return (
    <ul class="songs">
      {songs.value.map((song) => (
        <li key={song.id}>
          <button
            type="button"
            aria-pressed={`${song.id === current}`}
            onClick={() => player.load(song)}
          >
            <strong>{song.id}</strong>
            <span>
              BPM {Math.round(song.bpm * 10) / 10} ・{" "}
              {formatTime(song.durationMs)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function Empty() {
  return (
    <div class="notice">
      <p>
        まだ曲がありません。プロジェクトのフォルダで次を実行し、このページを再読み込みしてください。
      </p>
      <pre>
        uv run chartgen demo -o demo.wav{"\n"}
        uv run chartgen build demo.wav -o songs/Demo
      </pre>
    </div>
  )
}

function Difficulties() {
  const counts = player.song.value?.summary.noteCounts
  if (!counts) return null
  return (
    <div class="difficulties" role="group" aria-label="難易度">
      {DIFFICULTIES.map((difficulty) => (
        <button
          key={difficulty}
          type="button"
          class={difficulty}
          aria-pressed={`${difficulty === player.difficulty.value}`}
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
