/** @jsxImportSource hono/jsx/dom */
import { signal } from 'hono/jsx/signal'
import { componentRuns } from '../component-runs'
import { type ChatHandle, SignalChat, UseStateChat } from './panels'
import '../controls.css'
import './bench.css'

const UPDATES = 200
const UPDATES_PER_FRAME = 5
const HISTORY_SIZES = [100, 500, 2000]

type Result = { runs: number; ms: number }

const historySize = signal(500)
const memoized = signal(false)
const running = signal(false)
const results = signal<{ useState?: Result; signal?: Result }>({})

const useStateHandle: ChatHandle = { append: () => {}, reset: () => {} }
const signalHandle: ChatHandle = { append: () => {}, reset: () => {} }

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))

const nextMutation = (target: Node) =>
  new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      observer.disconnect()
      resolve()
    })
    observer.observe(target, { subtree: true, childList: true, characterData: true })
  })

const measure = async (handle: ChatHandle, panelId: string): Promise<Result> => {
  const panel = document.getElementById(panelId)!
  handle.reset()
  await nextFrame()
  componentRuns.count = 0

  let ms = 0
  for (let sent = 0; sent < UPDATES; sent += UPDATES_PER_FRAME) {
    // 1 回ずつ測らない: performance.now() の粒度が粗く、速い更新は誤差に埋もれる
    const start = performance.now()
    for (let i = 0; i < UPDATES_PER_FRAME; i++) {
      const applied = nextMutation(panel)
      handle.append('あ')
      await applied
    }
    ms += performance.now() - start
    await nextFrame()
  }
  return { runs: componentRuns.count, ms }
}

const run = async () => {
  running.value = true
  results.value = {}
  // 並行して測らない: 互いの処理時間が混ざる
  const useStateResult = await measure(useStateHandle, 'chat-use-state')
  results.value = { useState: useStateResult }
  const signalResult = await measure(signalHandle, 'chat-signal')
  results.value = { useState: useStateResult, signal: signalResult }
  running.value = false
}

const ResultRow = ({ label, result }: { label: string; result: Result | undefined }) => (
  <tr>
    <th>{label}</th>
    <td>{result ? result.runs.toLocaleString() : '-'}</td>
    <td>{result ? `${(result.ms / UPDATES).toFixed(3)} ms` : '-'}</td>
    <td>{result ? `${result.ms.toFixed(1)} ms` : '-'}</td>
  </tr>
)

const Results = () => (
  <table>
    <thead>
      <tr>
        <th>版</th>
        <th>関数の実行回数</th>
        <th>更新 1 回</th>
        <th>合計</th>
      </tr>
    </thead>
    <tbody>
      <ResultRow label={memoized.value ? 'useState + memo' : 'useState'} result={results.value.useState} />
      <ResultRow label="signal" result={results.value.signal} />
    </tbody>
  </table>
)

export const Bench = () => {
  const history = Array.from({ length: historySize.value }, (_, i) => `過去のメッセージ ${i + 1}`)

  return (
    <>
      <h1>useState と signal の比較</h1>
      <p>返答を 1 文字ずつ {UPDATES} 回追記します。時間は更新してから DOM が変わるまでで、レイアウトと描画は含みません。</p>
      <div class="controls">
        <label>
          過去のメッセージ{' '}
          <select
            disabled={running}
            onChange={(e) => {
              results.value = {}
              historySize.value = Number((e.target as HTMLSelectElement).value)
            }}
          >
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
            disabled={running}
            onChange={(e) => {
              results.value = {}
              memoized.value = (e.target as HTMLInputElement).checked
            }}
          />{' '}
          useState 版で memo を使う
        </label>
        <button type="button" disabled={running} onClick={run}>
          ベンチを実行
        </button>
      </div>
      <Results />
      <div class="panels">
        <section id="chat-use-state">
          <h2>useState</h2>
          <UseStateChat history={history} handle={useStateHandle} memoized={memoized.value} />
        </section>
        <section id="chat-signal">
          <h2>signal</h2>
          <SignalChat history={history} handle={signalHandle} />
        </section>
      </div>
    </>
  )
}
