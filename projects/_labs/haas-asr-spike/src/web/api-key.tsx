/** @jsxImportSource hono/jsx/dom */
import { useEffect, useRef, useState } from 'hono/jsx'
import type { KeyInfo } from './keys'

const formatDate = (time: number) => new Date(time).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'' | 'done' | 'failed'>('')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setState('done')
    } catch {
      setState('failed')
    }
    setTimeout(() => setState(''), 1500)
  }
  return (
    <button type="button" class="plain copy" aria-label={state ? undefined : label} onClick={copy}>
      <span aria-live="polite">{state === 'done' ? 'コピーしました' : state === 'failed' ? 'コピーできません' : 'コピー'}</span>
    </button>
  )
}

export function ApiKeyPanel({ token, onToken }: { token: string; onToken: (token: string) => void }) {
  const [key, setKey] = useState<KeyInfo | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const closed = useRef(false)

  const request = async (path = '', method = 'POST') => {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/key${path}`, { method })
      const body = (await response.json()) as { key: KeyInfo | null; token?: string; error?: string }
      if (closed.current) return
      if (!response.ok) throw new Error(body.error)
      setKey(body.key)
      setLoaded(true)
      setConfirming(false)
      if (body.token) onToken(body.token)
    } catch (cause) {
      setError((cause instanceof Error && cause.message) || '通信に失敗しました。')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void request('', 'GET')
    return () => {
      closed.current = true
    }
  }, [])

  const url = `${location.origin}/v1/audio/transcriptions`
  const curl = [
    `curl ${url} \\`,
    `  -H "Authorization: Bearer ${token || 'YOUR_API_KEY'}" \\`,
    '  -F model=Haas-ja-v1.5 \\',
    '  -F file=@recording.mp3',
  ].join('\n')

  return (
    <>
      <div class="group">
        {loaded && !key && <p class="note">API キーを作ると、スクリプトやほかのアプリから文字起こしを呼べます。</p>}
        {key && (
          <dl>
            <div><dt>状態</dt><dd class={key.enabled ? 'on' : 'off'}>{key.enabled ? '有効' : '停止中'}</dd></div>
            <div><dt>キー</dt><dd><code>{key.prefix}…</code></dd></div>
            <div><dt>作成</dt><dd>{formatDate(key.createdAt)}</dd></div>
            <div><dt>最終使用</dt><dd>{key.lastUsedAt ? formatDate(key.lastUsedAt) : '未使用'}</dd></div>
          </dl>
        )}
        {loaded && !key && <button type="button" class="plain" disabled={busy} onClick={() => request()}>API キーを作成</button>}
        {key && (
          <div class="actions">
            <button type="button" class="plain" disabled={busy} onClick={() => request(key.enabled ? '/stop' : '/resume')}>
              {key.enabled ? '停止' : '再開'}
            </button>
            <button type="button" class="plain" disabled={busy || confirming} onClick={() => setConfirming(true)}>再生成</button>
          </div>
        )}
        <div class={confirming ? 'expand open' : 'expand'}>
          <div>
            <p class="note">今のキーはすぐに使えなくなります。</p>
            <div class="actions">
              <button type="button" class="plain" disabled={busy} onClick={() => setConfirming(false)}>キャンセル</button>
              <button type="button" class="plain danger" disabled={busy} onClick={() => request('/regenerate')}>再生成する</button>
            </div>
          </div>
        </div>
        <p class={error ? 'error open' : 'error'} role="alert"><span>{error}</span></p>
      </div>

      <div class={token ? 'expand open' : 'expand'}>
        <div>
          <div class="group token">
            <p>新しい API キー</p>
            <code>{token}</code>
            <p class="note">設定を閉じると、もう表示できません。今のうちに保存してください。</p>
            <CopyButton text={token} label="API キーをコピー" />
          </div>
        </div>
      </div>

      {key && (
        <div class="group sample">
          <header>
            <span>使い方（curl）</span>
            <CopyButton text={curl} label="curl の例をコピー" />
          </header>
          <pre tabindex={0}><code>{curl}</code></pre>
          <p class="note">
            {token ? '新しいキーが入っています。' : 'YOUR_API_KEY を保存したキーに置き換えてください。'}
            音声は 60 秒までです。返り値の例: <code>{'{"text":"こんにちは"}'}</code>
          </p>
        </div>
      )}
    </>
  )
}
