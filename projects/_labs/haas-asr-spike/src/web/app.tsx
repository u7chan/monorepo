import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { decode, RATE, wav } from '../audio'
import { type Auth, isPin, SESSION_SECONDS } from './auth'
import { MAX_SECONDS } from './limits'
import { fetchModel } from './model'
import { Page } from './page'

const MODES = ['verbatim', 'intended']
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]']
const SESSION_COOKIE = 'haas_asr_session'
const BROKEN_AUTH = 'PIN の保存データを読み取れません。README の「PIN」を確認してください。'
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

type Options = { speechUrl: string; clientJs: string; css: string; allowedHost?: string; auth: Auth; trustProxy?: boolean }

export function createApp({ speechUrl, clientJs, css, allowedHost, auth, trustProxy }: Options) {
  const app = new Hono<{ Bindings: Pick<Bun.Server<undefined>, 'requestIP'>; Variables: { client: string } }>()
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

  const cookieOptions = (c: Context) =>
    ({ path: '/', httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).hostname === allowedHost }) as const
  const startSession = (c: Context, token: string) =>
    setCookie(c, SESSION_COOKIE, token, { ...cookieOptions(c), maxAge: SESSION_SECONDS })
  const readPin = async (c: Context) => {
    const body = (await c.req.json().catch(() => null)) as { pin?: unknown } | null
    return isPin(body?.pin) ? body.pin : null
  }

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    // bodyLimit が Request を作り直すと、接続元を取れなくなる
    if (c.req.path === '/api/auth/login') {
      const forwarded = trustProxy ? c.req.header('X-Forwarded-For')?.split(',').at(-1)?.trim() : undefined
      c.set('client', forwarded || c.env.requestIP(c.req.raw)?.address || 'unknown')
    }
    await next()
  })
  app.use('/api/auth/*', bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: '入力が大きすぎます。' }, 413) }))

  app.get('/api/auth/session', (c) => c.json({ state: auth.state(getCookie(c, SESSION_COOKIE)) }))

  app.post('/api/auth/setup', async (c) => {
    const pin = await readPin(c)
    if (!pin) return c.json({ error: 'PIN は 6 桁の数字にしてください。' }, 400)
    let token: string | null
    try {
      token = await auth.setup(pin)
    } catch (cause) {
      console.error('Failed to save the PIN', cause)
      return c.json({ error: 'PIN を保存できません。保存先に書き込めるか確認してください。' }, 500)
    }
    if (!token) return c.json({ error: 'PIN は登録済みです。' }, 409)
    startSession(c, token)
    return c.body(null, 204)
  })

  app.post('/api/auth/login', async (c) => {
    const pin = await readPin(c)
    if (!pin) return c.json({ error: 'PIN は 6 桁の数字にしてください。' }, 400)
    const result = await auth.login(pin, c.get('client'))
    switch (result.status) {
      case 'ok':
        startSession(c, result.token)
        return c.body(null, 204)
      case 'locked':
        c.header('Retry-After', String(result.seconds))
        return c.json({ error: `試行回数が多すぎます。約 ${Math.ceil(result.seconds / 60)} 分後にもう一度試してください。` }, 429)
      case 'wrong':
        return c.json({ error: 'PIN が違います。' }, 401)
      case 'setup_required':
        return c.json({ error: 'PIN が未登録です。' }, 409)
      case 'broken':
        return c.json({ error: BROKEN_AUTH }, 503)
    }
  })

  app.post('/api/auth/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE, cookieOptions(c))
    return c.body(null, 204)
  })

  app.use('/api/*', async (c, next) => {
    const state = auth.state(getCookie(c, SESSION_COOKIE))
    if (state === 'broken') return c.json({ error: BROKEN_AUTH }, 503)
    if (state !== 'authenticated') return c.json({ error: 'ログインが必要です。ページを再読み込みしてください。' }, 401)
    await next()
  })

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
