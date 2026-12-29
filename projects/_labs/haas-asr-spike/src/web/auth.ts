import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const SESSION_SECONDS = 30 * 24 * 60 * 60
const MAX_FAILURES = 5
const LOCK_MS = 15 * 60 * 1000
const PIN_HASH = /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]{43}\$[A-Za-z0-9+/]{43}$/

type Stored = { pinHash: string; sessionKey: string }
type LoginResult =
  | { status: 'ok'; token: string }
  | { status: 'locked'; seconds: number }
  | { status: 'wrong' | 'setup_required' | 'broken' }

export type Auth = ReturnType<typeof createAuth>

export const isPin = (value: unknown): value is string => typeof value === 'string' && /^\d{6}$/.test(value)

const hasCode = (error: unknown, code: string) => error instanceof Error && 'code' in error && error.code === code

export function createAuth({ dataDir, now = Date.now }: { dataDir: string; now?: () => number }) {
  const path = join(dataDir, 'auth.json')
  const attempts = new Map<string, number[]>()

  const read = (): Stored | 'setup_required' | 'broken' => {
    try {
      const { pinHash, sessionKey } = JSON.parse(readFileSync(path, 'utf8')) as Partial<Stored>
      if (!pinHash || !PIN_HASH.test(pinHash) || !/^[0-9a-f]{64}$/.test(sessionKey ?? '')) return 'broken'
      return { pinHash, sessionKey: sessionKey! }
    } catch (error) {
      return hasCode(error, 'ENOENT') ? 'setup_required' : 'broken'
    }
  }

  const sign = (sessionKey: string, expires: string) =>
    createHmac('sha256', Buffer.from(sessionKey, 'hex')).update(expires).digest('base64url')
  const issue = (sessionKey: string) => {
    const expires = String(now() + SESSION_SECONDS * 1000)
    return `${expires}.${sign(sessionKey, expires)}`
  }

  // 照合の後に数えると、同時に送られた試行が上限をすり抜ける
  const reserveAttempt = (client: string, at: number) => {
    for (const [key, times] of attempts) {
      const active = (time: number) => at - time < LOCK_MS
      const recent = times.length >= MAX_FAILURES && active(times.at(-1)!) ? times : times.filter(active)
      if (recent.length) attempts.set(key, recent)
      else attempts.delete(key)
    }
    const times = attempts.get(client) ?? []
    if (times.length >= MAX_FAILURES) return Math.ceil((times.at(-1)! + LOCK_MS - at) / 1000)
    attempts.set(client, [...times, at])
    return 0
  }
  const cancelAttempt = (client: string, at: number) => {
    const times = attempts.get(client) ?? []
    const index = times.indexOf(at)
    if (index >= 0) attempts.set(client, times.toSpliced(index, 1))
  }

  return {
    state(token?: string) {
      const stored = read()
      if (typeof stored === 'string') return stored
      const [expires, signature] = (token ?? '').split('.')
      const expected = Buffer.from(sign(stored.sessionKey, expires))
      const actual = Buffer.from(signature ?? '')
      const valid = expected.length === actual.length && timingSafeEqual(expected, actual) && Number(expires) > now()
      return valid ? 'authenticated' : 'login_required'
    },

    async setup(pin: string): Promise<string | null> {
      if (read() !== 'setup_required') return null
      const stored: Stored = { pinHash: await Bun.password.hash(pin, 'argon2id'), sessionKey: randomBytes(32).toString('hex') }
      mkdirSync(dataDir, { recursive: true, mode: 0o700 })
      try {
        writeFileSync(path, JSON.stringify(stored), { mode: 0o600, flag: 'wx' })
      } catch (error) {
        if (hasCode(error, 'EEXIST')) return null
        throw error
      }
      return issue(stored.sessionKey)
    },

    async login(pin: string, client: string): Promise<LoginResult> {
      const stored = read()
      if (typeof stored === 'string') return { status: stored }
      const at = now()
      const seconds = reserveAttempt(client, at)
      if (seconds > 0) return { status: 'locked', seconds }
      try {
        if (!(await Bun.password.verify(pin, stored.pinHash))) return { status: 'wrong' }
      } catch (cause) {
        cancelAttempt(client, at)
        console.error('Failed to verify the PIN', cause)
        return { status: 'broken' }
      }
      attempts.delete(client)
      return { status: 'ok', token: issue(stored.sessionKey) }
    },
  }
}
