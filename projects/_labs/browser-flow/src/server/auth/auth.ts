import { Hono, type Context } from 'hono'
import { getSignedCookie, setSignedCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import { validator } from 'hono/validator'
import { loadCredentials, registerPin } from './credentials'

const cookieName = 'browser-flow-session'
const sessionSeconds = 30 * 24 * 60 * 60
const retryDelayMs = 5000

export function createAuth(dataDir: string) {
  let retryAt = 0

  async function isAuthenticated(c: Context, secret: string) {
    const expiresAt = await getSignedCookie(c, secret, cookieName)
    return Number(expiresAt || 0) > Date.now()
  }

  async function startSession(c: Context, secret: string) {
    await setSignedCookie(c, cookieName, String(Date.now() + sessionSeconds * 1000), secret, {
      httpOnly: true,
      sameSite: 'Strict',
      secure: c.req.header('X-Forwarded-Proto') === 'https',
      path: '/api',
      maxAge: sessionSeconds,
    })
    return c.json({ ok: true }, 200)
  }

  const validatePin = validator('json', (body: { pin: string }, c) =>
    typeof body?.pin === 'string' && /^\d{6}$/.test(body.pin)
      ? { pin: body.pin }
      : c.json({ error: 'PINは6桁の数字です' }, 400),
  )

  const routes = new Hono()
    .get('/session', async (c) => {
      const credentials = loadCredentials(dataDir)
      return c.json({
        registered: credentials !== null,
        authenticated: credentials !== null && (await isAuthenticated(c, credentials.secret)),
      })
    })
    .post('/register', validatePin, (c) => {
      if (loadCredentials(dataDir)) return c.json({ error: 'PINは登録済みです' }, 409)
      const credentials = registerPin(dataDir, c.req.valid('json').pin)
      if (!credentials) return c.json({ error: 'PINは登録済みです' }, 409)
      return startSession(c, credentials.secret)
    })
    .post('/login', validatePin, (c) => {
      const credentials = loadCredentials(dataDir)
      if (!credentials) return c.json({ error: 'PINが登録されていません' }, 409)
      if (Date.now() < retryAt) return c.json({ error: '5秒待ってから再試行してください' }, 429)
      // 非同期の verify にしない: 照合を待つ間に届いた要求が、待ち時間の確認をすり抜ける
      if (!Bun.password.verifySync(c.req.valid('json').pin, credentials.pinHash)) {
        retryAt = Date.now() + retryDelayMs
        return c.json({ error: 'PINが違います' }, 401)
      }
      return startSession(c, credentials.secret)
    })

  const requireSession = createMiddleware(async (c, next) => {
    const credentials = loadCredentials(dataDir)
    if (!credentials || !(await isAuthenticated(c, credentials.secret)))
      return c.json({ error: 'PINを入力してください' }, 401)
    await next()
  })

  return { routes, requireSession }
}
