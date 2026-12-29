import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { decode, RATE, wav } from '../audio'
import { MAX_SECONDS } from './limits'
import { fetchModel } from './model'
import { Page } from './page'

const MODES = ['verbatim', 'intended']
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]']
const GRACE_SECONDS = 5
const PUBLIC_DIR = resolve(import.meta.dir, '../../public')
const PUBLIC_FILES = {
  'favicon.svg': 'image/svg+xml',
  'apple-touch-icon.png': 'image/png',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png',
  'icon-maskable-512.png': 'image/png',
  'manifest.webmanifest': 'application/manifest+json',
}

type Options = { speechUrl: string; clientJs: string; css: string; allowedHost?: string }

export function createApp({ speechUrl, clientJs, css, allowedHost }: Options) {
  const app = new Hono()
  const hosts = allowedHost ? [...LOCAL_HOSTS, allowedHost] : LOCAL_HOSTS

  app.use(async (c, next) => {
    if (!hosts.includes(new URL(c.req.url).hostname)) return c.json({ error: 'このホスト名では利用できません。' }, 403)
    await next()
  })
  app.post('*', async (c, next) => {
    // hono/csrf は Sec-Fetch-Site だけでも通すため、Host と Origin の組を直接確かめる
    const { hostname, origin } = new URL(c.req.url)
    const expected = hostname === allowedHost ? `https://${allowedHost}` : origin
    if (c.req.header('Origin') !== expected) return c.json({ error: '別のサイトからは利用できません。' }, 403)
    await next()
  })

  app.get('/', (c) => c.html(<Page />))
  app.get('/client.js', (c) => c.body(clientJs, 200, { 'Content-Type': 'text/javascript; charset=utf-8' }))
  app.get('/style.css', (c) => c.body(css, 200, { 'Content-Type': 'text/css; charset=utf-8' }))

  for (const [name, type] of Object.entries(PUBLIC_FILES)) {
    app.get(`/${name}`, () => new Response(Bun.file(join(PUBLIC_DIR, name)), { headers: { 'Content-Type': type } }))
  }

  app.get('/api/model', async (c) => {
    try {
      return c.json(await fetchModel(speechUrl))
    } catch {
      return c.json({ error: 'モデル情報を取得できませんでした。' }, 502)
    }
  })

  app.post(
    '/api/transcribe',
    bodyLimit({ maxSize: 10 * 1024 * 1024, onError: (c) => c.json({ error: '音声が大きすぎます。' }, 413) }),
    async (c) => {
      const { file, mode } = await c.req.parseBody()
      if (!(file instanceof File) || file.size === 0) return c.json({ error: '音声がありません。' }, 400)
      if (typeof mode !== 'string' || !MODES.includes(mode)) return c.json({ error: '書き方の指定が不正です。' }, 400)

      const started = performance.now()
      let pcm: Int16Array
      const dir = await mkdtemp(join(tmpdir(), 'haas-asr-'))
      try {
        // Safari の MP4 は末尾に索引があり、パイプでは読めない
        const path = join(dir, 'recording')
        await Bun.write(path, file)
        pcm = await decode(path)
      } catch {
        return c.json({ error: '音声を読み取れませんでした。' }, 400)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
      const audioSeconds = pcm.length / RATE
      if (audioSeconds === 0) return c.json({ error: '音声がありません。' }, 400)
      if (audioSeconds > MAX_SECONDS + GRACE_SECONDS) {
        return c.json({ error: `録音は ${MAX_SECONDS} 秒までです。` }, 413)
      }

      // chunking_strategy は文字の欠落が増えたため付けない（README 参照）
      const form = new FormData()
      form.set('file', new File([wav(pcm)], 'audio.wav'))
      form.set('transcript_mode', mode)
      let response: Response
      try {
        response = await fetch(`${speechUrl}/v1/audio/transcriptions`, {
          method: 'POST',
          body: form,
          signal: c.req.raw.signal,
        })
      } catch {
        return c.json({ error: '文字起こしサーバーに接続できません。speech serve が起動しているか確認してください。' }, 502)
      }
      if (!response.ok) return c.json({ error: `文字起こしに失敗しました（${response.status}）。` }, 502)
      const { text } = (await response.json()) as { text: string }
      return c.json({ text, audioSeconds, processSeconds: (performance.now() - started) / 1000 })
    },
  )
  return app
}
