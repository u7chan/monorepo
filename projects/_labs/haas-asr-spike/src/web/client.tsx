/** @jsxImportSource hono/jsx/dom */
import { useEffect, useRef, useState } from 'hono/jsx'
import { render } from 'hono/jsx/dom'
import { MAX_SECONDS } from './limits'
import { startWaveform } from './waveform'

type Phase = 'idle' | 'starting' | 'recording' | 'processing'
type Result = { text: string; audioSeconds: number; processSeconds: number }

const THEMES = [['auto', '自動'], ['light', 'ライト'], ['dark', 'ダーク']] as const
const MODES = [['verbatim', 'そのまま'], ['intended', '整える']] as const
const HINTS: Record<Phase, string> = {
  idle: `タップして録音（最大 ${MAX_SECONDS} 秒）`,
  starting: 'マイクを準備しています…',
  recording: 'タップして停止・文字起こし',
  processing: '文字起こし中…',
}

function Segmented<T extends string>(props: {
  label: string
  options: readonly (readonly [T, string])[]
  value: T
  disabled?: boolean
  onChange: (value: T) => void
}) {
  const index = props.options.findIndex(([value]) => value === props.value)
  return (
    <fieldset class="segmented" disabled={props.disabled} style={{ '--count': String(props.options.length), '--index': String(index) }}>
      <legend>{props.label}</legend>
      <span class="thumb" aria-hidden="true" />
      {props.options.map(([value, text]) => (
        <button type="button" key={value} aria-pressed={value === props.value} onClick={() => props.onChange(value)}>
          {text}
        </button>
      ))}
    </fieldset>
  )
}

function savedTheme() {
  const theme = document.documentElement.dataset.theme
  return theme === 'light' || theme === 'dark' ? theme : 'auto'
}

function App() {
  const [phase, setPhase] = useState<Phase>('idle')
  const [seconds, setSeconds] = useState(0)
  const [text, setText] = useState('')
  const [stats, setStats] = useState('')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [mode, setMode] = useState<'verbatim' | 'intended'>('verbatim')
  const [theme, setTheme] = useState<'auto' | 'light' | 'dark'>(savedTheme())
  const recorder = useRef<MediaRecorder | null>(null)
  const waveform = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    if (phase !== 'recording' && phase !== 'processing') return
    const started = performance.now()
    setSeconds(0)
    const timer = setInterval(() => setSeconds((performance.now() - started) / 1000), 100)
    return () => clearInterval(timer)
  }, [phase])

  useEffect(() => {
    if (phase !== 'recording' || !waveform.current || !recorder.current) return
    try {
      return startWaveform(waveform.current, recorder.current.stream)
    } catch (cause) {
      console.warn('Waveform is unavailable', cause)
    }
  }, [phase])

  const changeTheme = (value: 'auto' | 'light' | 'dark') => {
    setTheme(value)
    if (value === 'auto') {
      delete document.documentElement.dataset.theme
      localStorage.removeItem('theme')
    } else {
      document.documentElement.dataset.theme = value
      localStorage.setItem('theme', value)
    }
  }

  const transcribe = async (audio: Blob) => {
    setPhase('processing')
    try {
      const form = new FormData()
      form.set('file', audio, 'recording')
      form.set('mode', mode)
      const response = await fetch('/api/transcribe', { method: 'POST', body: form })
      const body = (await response.json()) as Result & { error?: string }
      if (!response.ok) throw new Error(body.error)
      if (body.text) setText((current) => (current ? `${current}\n${body.text}` : body.text))
      else setError('音声を聞き取れませんでした。')
      setStats(`録音 ${body.audioSeconds.toFixed(1)} 秒 ・ 処理 ${body.processSeconds.toFixed(1)} 秒`)
    } catch (cause) {
      setError((cause instanceof Error && cause.message) || '文字起こしに失敗しました。')
    } finally {
      setPhase('idle')
    }
  }

  const start = async () => {
    setError('')
    setStats('')
    setPhase('starting')
    let stream: MediaStream | undefined
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
      const active = stream
      const media = new MediaRecorder(active)
      const chunks: Blob[] = []
      media.ondataavailable = (event) => chunks.push(event.data)
      media.onstop = () => {
        clearTimeout(limit)
        active.getTracks().forEach((track) => track.stop())
        void transcribe(new Blob(chunks, { type: media.mimeType }))
      }
      media.start()
      const limit = setTimeout(() => media.state === 'recording' && media.stop(), MAX_SECONDS * 1000)
      recorder.current = media
      setPhase('recording')
    } catch {
      stream?.getTracks().forEach((track) => track.stop())
      setError('マイクを使えません。ブラウザの許可設定と、localhost で開いているかを確認してください。')
      setPhase('idle')
    }
  }

  const toggle = () => {
    if (phase === 'idle') void start()
    else if (phase === 'recording' && recorder.current?.state === 'recording') recorder.current.stop()
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setError('コピーできませんでした。')
    }
  }

  const progress = phase === 'recording' ? Math.min(seconds / MAX_SECONDS, 1) : 0
  return (
    <main>
      <header>
        <h1>文字起こし</h1>
        <Segmented label="外観" options={THEMES} value={theme} onChange={changeTheme} />
      </header>

      <section class="card result">
        <textarea
          aria-label="文字起こし結果"
          placeholder="ここに結果が表示されます"
          value={text}
          onInput={(event) => setText((event.target as HTMLTextAreaElement).value)}
        />
        <footer>
          <span role="status">{stats}</span>
          <button type="button" class="plain" disabled={!text} onClick={() => setText('')}>消去</button>
          <button type="button" class="plain" disabled={!text} onClick={copy}>{copied ? 'コピーしました' : 'コピー'}</button>
        </footer>
      </section>

      <p class={error ? 'error open' : 'error'} role="alert"><span>{error}</span></p>

      <section class="controls">
        <Segmented label="書き方" options={MODES} value={mode} disabled={phase !== 'idle'} onChange={setMode} />
        <canvas ref={waveform} class={phase === 'recording' ? 'waveform active' : 'waveform'} aria-hidden="true" />
        <button
          type="button"
          class={`record ${phase}`}
          style={{ '--progress': String(progress) }}
          disabled={phase === 'starting' || phase === 'processing'}
          aria-label={phase === 'recording' ? '停止して文字起こし' : '録音を開始'}
          onClick={toggle}
        >
          <span />
        </button>
        <p class="time">{phase === 'recording' ? `${Math.floor(seconds)} / ${MAX_SECONDS} 秒` : phase === 'processing' ? `${seconds.toFixed(1)} 秒` : '\u00a0'}</p>
        <p class="hint" aria-live="polite">{HINTS[phase]}</p>
      </section>
    </main>
  )
}

render(<App />, document.getElementById('root')!)
