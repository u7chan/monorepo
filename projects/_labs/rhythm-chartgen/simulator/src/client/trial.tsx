import { render } from "hono/jsx/dom"
import { signal } from "hono/jsx/signal"
import type { Pair } from "../shared/pair"
import { listenKeys } from "./keys"
import { player } from "./player"
import { Dock } from "./ui/Dock"
import { Difficulties } from "./ui/Library"
import { Overview } from "./ui/Overview"
import { Score } from "./ui/Score"
import { SettingsPanel } from "./ui/SettingsPanel"
import { Stage } from "./ui/Stage"
import "./styles.css"
import "./trial.css"

const initialOverview = new URLSearchParams(location.search).get("overview")
const showOverview = signal(initialOverview !== null)
const pairs = signal<Pair[]>([])

function Library() {
  const id = player.loading.value ?? player.song.value?.summary.id
  const active = pairs.value.find((p) => p.left.id === id || p.right.id === id)
  return (
    <aside class="library" aria-label="比較ペアと難易度">
      <header>
        <h1>
          rhythm<b>chartgen</b>
        </h1>
        <p>比較試遊</p>
      </header>
      <ul class="songs">
        {pairs.value.map((pair) => (
          <li key={pair.left.id}>
            <button
              type="button"
              aria-pressed={pair === active ? "true" : "false"}
              onClick={() => player.load(pair.left, pair)}
            >
              <strong>
                {pair.left.id}　/　{pair.right.id}
              </strong>
              <span>{pair.bars.join("〜")} 小節</span>
            </button>
          </li>
        ))}
      </ul>
      <button
        class="focus-bars"
        type="button"
        disabled={!active || !!player.loading.value}
        onClick={() => active && player.focusBars(active.bars)}
      >
        ↻ 比較区間に戻る
      </button>
      <Difficulties />
    </aside>
  )
}

function Trial() {
  const id = player.song.value?.summary.id
  const pair = pairs.value.find((p) => p.left.id === id || p.right.id === id)
  const visible =
    showOverview.value && pair && !player.error.value && !player.loading.value
  return (
    <main
      class="app trial"
      onMouseDown={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest("button, .timeline")
        )
          event.preventDefault()
      }}
    >
      <Library />
      <Stage showOverview={() => (showOverview.value = true)} />
      {visible && (
        <Overview bars={pair.bars} close={() => (showOverview.value = false)} />
      )}
      <aside class="side" aria-label="左の成績と設定">
        <Score />
        <SettingsPanel trial />
      </aside>
      <Dock />
    </main>
  )
}

async function load() {
  try {
    const response = await fetch("/api/pairs")
    if (!response.ok) throw new Error()
    pairs.value = await response.json()
    const first =
      pairs.value.find(
        (pair) =>
          pair.left.id === initialOverview || pair.right.id === initialOverview,
      ) ?? pairs.value[0]!
    await player.load(first.left, first)
  } catch {
    player.error.value = "比較ペアを取得できませんでした"
  }
}

player.difficulty.value = "expert"
listenKeys()
render(<Trial />, document.getElementById("app")!)
void load()
