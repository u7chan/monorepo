/** @jsxImportSource hono/jsx/dom */
import { flushSync } from 'hono/jsx/dom'
import { batch, computed, type Signal, signal } from 'hono/jsx/signal'
import { componentRuns } from '../component-runs'
import type { PaneHandle, Seed } from './pane'
import { SignalPane, signalPane } from './signal-pane'
import { StatePane, statePane } from './state-pane'
import '../controls.css'
import './chat.css'

type Stats = { updates: number; runs: number; ms: number }
type Side = { label: string; pane: PaneHandle; stats: Signal<Stats> }

const HISTORY_SIZES = [0, 100, 1000, 10000]
const NO_STATS: Stats = { updates: 0, runs: 0, ms: 0 }

const historySize = signal(0)
const memoized = signal(false)
const sequential = signal(false)
const preparing = signal(false)
const receiving = signal(false)
const turn = signal('')
const busy = computed(() => preparing.value || receiving.value)
const status = computed(() => (preparing.value ? '準備中…' : turn.value))
const stateStats = signal(NO_STATS)
const signalStats = signal(NO_STATS)
const sides: Side[] = [
  { label: 'useState', pane: statePane, stats: stateStats },
  { label: 'signal', pane: signalPane, stats: signalStats },
]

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

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))

const changeHistory = async (size: number) => {
  preparing.value = true
  // すぐに作らない: 件数が多いと画面が固まり、「準備中…」が描かれない
  await nextFrame()
  await nextFrame()
  resetHistory(size)
  await nextFrame()
  preparing.value = false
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

const append = (targets: Side[], chunk: string) => {
  const measured = targets.map(({ pane, stats }) => measure(stats.peek(), () => pane.append(chunk)))
  // 計測のたびに書かない: 次の側の計測に、結果表示の再描画が混ざる
  targets.forEach(({ stats }, index) => {
    stats.value = measured[index]
  })
}

// 同時に流すときは版ごとに受信しない: 届く区切りが変わると、更新の回数がそろわない
const reply = async (targets: Side[], added: Seed[]) => {
  targets.forEach(({ pane }) => pane.add(added))
  try {
    const response = await fetch('/api/reply')
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) append(targets, chunk.value)
  } catch {
    append(targets, '\n\n> 受信に失敗しました。')
  }
}

const send = async (text: string) => {
  const added = [createSeed('user', text), createSeed('assistant', '')]
  const turns = sequential.value ? sides.map((side) => [side]) : [sides]
  receiving.value = true
  resetStats()
  try {
    for (const targets of turns) {
      turn.value = targets.length === 1 ? `${targets[0].label} を実行中…` : ''
      await reply(targets, added)
      await nextFrame()
    }
  } finally {
    turn.value = ''
    receiving.value = false
  }
}

const submit = (event: Event) => {
  event.preventDefault()
  const input = (event.target as HTMLFormElement).elements.namedItem('message') as HTMLInputElement
  const text = input.value.trim()
  if (!text || busy.value) return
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
    <p>
      同時に流すと画面の動きは遅い方にそろうので、滑らかさを見るなら「片側ずつ実行」にします。画面に出すのは直近 20 件だけです。
    </p>
    <div class="controls">
      <label>
        過去のメッセージ{' '}
        <select disabled={busy} onChange={(e) => changeHistory(Number((e.target as HTMLSelectElement).value))}>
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
          checked={sequential}
          disabled={busy}
          onChange={(e) => {
            sequential.value = (e.target as HTMLInputElement).checked
          }}
        />{' '}
        片側ずつ実行（useState → signal）
      </label>
      <label>
        <input
          type="checkbox"
          class="switch"
          checked={memoized.value}
          disabled={busy}
          onChange={(e) => {
            memoized.value = (e.target as HTMLInputElement).checked
            resetStats()
          }}
        />{' '}
        useState 版で memo を使う
      </label>
      <span role="status">{status}</span>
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
      <button type="submit" disabled={busy}>
        送信
      </button>
    </form>
  </>
)
