/** @jsxImportSource hono/jsx/dom */
import { flushSync } from 'hono/jsx/dom'
import { batch, type Signal, signal } from 'hono/jsx/signal'
import { componentRuns } from '../component-runs'
import type { Seed } from './pane'
import { SignalPane, signalPane } from './signal-pane'
import { StatePane, statePane } from './state-pane'
import '../controls.css'
import './chat.css'

type Stats = { updates: number; runs: number; ms: number }

const HISTORY_SIZES = [0, 100, 1000]
const NO_STATS: Stats = { updates: 0, runs: 0, ms: 0 }

const historySize = signal(0)
const memoized = signal(false)
const receiving = signal(false)
const stateStats = signal(NO_STATS)
const signalStats = signal(NO_STATS)

let nextId = 0
// crypto.randomUUID にしない: HTTPS でも localhost でもない開き方では使えない
const createSeed = (role: Seed['role'], text: string): Seed => ({ id: nextId++, role, text })

const resetStats = () => {
  stateStats.value = NO_STATS
  signalStats.value = NO_STATS
}

const resetHistory = (size: number) => {
  const history = Array.from({ length: size }, (_, i) =>
    i % 2 === 0 ? createSeed('user', `過去の質問 ${i / 2 + 1}`) : createSeed('assistant', `過去の返答 **${(i + 1) / 2}**`)
  )
  statePane.reset(history)
  signalPane.reset(history)
  historySize.value = size
  resetStats()
}

const measure = (stats: Stats, update: () => void): Stats => {
  const runsBefore = componentRuns.count
  const startedAt = performance.now()
  // DOM の変化を待って測らない: 追記しても DOM が変わらない回があり、完了を検知できない
  flushSync(() => batch(update))
  return {
    updates: stats.updates + 1,
    runs: stats.runs + componentRuns.count - runsBefore,
    ms: stats.ms + performance.now() - startedAt,
  }
}

const append = (chunk: string) => {
  const nextStateStats = measure(stateStats.peek(), () => statePane.append(chunk))
  const nextSignalStats = measure(signalStats.peek(), () => signalPane.append(chunk))
  // 片方ずつ書かない: 次の計測に、結果表示の再描画が混ざる
  stateStats.value = nextStateStats
  signalStats.value = nextSignalStats
}

// 版ごとに受信しない: 届く区切りが変わると、更新の回数がそろわない
const receive = async () => {
  const response = await fetch('/api/reply')
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) append(chunk.value)
}

const send = async (text: string) => {
  const added = [createSeed('user', text), createSeed('assistant', '')]
  receiving.value = true
  resetStats()
  statePane.add(added)
  signalPane.add(added)
  try {
    await receive()
  } catch {
    append('\n\n> 受信に失敗しました。')
  } finally {
    receiving.value = false
  }
}

const submit = (event: Event) => {
  event.preventDefault()
  const input = (event.target as HTMLFormElement).elements.namedItem('message') as HTMLInputElement
  const text = input.value.trim()
  if (!text || receiving.value) return
  input.value = ''
  send(text)
}

const StatsView = ({ stats }: { stats: Signal<Stats> }) => {
  const { updates, runs, ms } = stats.value
  return (
    <dl class="stats">
      <dt>更新</dt>
      <dd>{updates} 回</dd>
      <dt>関数の実行</dt>
      <dd>{runs.toLocaleString()} 回</dd>
      <dt>合計時間</dt>
      <dd>{ms.toFixed(1)} ms</dd>
      <dt>更新 1 回</dt>
      <dd>{updates ? `${(ms / updates).toFixed(3)} ms` : '-'}</dd>
    </dl>
  )
}

export const Chat = () => (
  <>
    <h1>ストリーム表示の比較</h1>
    <p>何を送っても、固定の Markdown が両方に少しずつ返ります（LLM は呼びません）。時間にレイアウトと描画は含みません。</p>
    <div class="controls">
      <label>
        過去のメッセージ{' '}
        <select disabled={receiving} onChange={(e) => resetHistory(Number((e.target as HTMLSelectElement).value))}>
          {HISTORY_SIZES.map((size) => (
            <option key={size} value={String(size)} selected={size === historySize.value}>
              {size} 件
            </option>
          ))}
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          class="switch"
          checked={memoized.value}
          disabled={receiving}
          onChange={(e) => {
            memoized.value = (e.target as HTMLInputElement).checked
            resetStats()
          }}
        />{' '}
        useState 版で memo を使う
      </label>
    </div>
    <div class="panes">
      <section id="pane-state">
        <h2>useState</h2>
        <StatsView stats={stateStats} />
        <div class="log">
          <StatePane memoized={memoized.value} />
        </div>
      </section>
      <section id="pane-signal">
        <h2>signal</h2>
        <StatsView stats={signalStats} />
        <div class="log">
          <SignalPane />
        </div>
      </section>
    </div>
    <form onSubmit={submit}>
      <input name="message" aria-label="メッセージ" placeholder="メッセージ" autocomplete="off" />
      <button type="submit" disabled={receiving}>
        送信
      </button>
    </form>
  </>
)
