import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createApp } from '../../src/server/app'
import { clearPin } from '../../src/server/auth/credentials'
import { cookieOf, registerPin, submitPin, temporaryDir } from '../helpers'

const base = 'http://127.0.0.1:3000'
const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000
let dataDir: string
let app: ReturnType<typeof createApp>

function openApp() {
  return createApp({
    hostname: '127.0.0.1',
    flowsDir: dataDir,
    dataDir,
    keysDir: dataDir,
    secrets: {},
  })
}

async function statusWith(cookie: string, path = '/api/flows') {
  return (await app.request(base + path, { headers: { Cookie: cookie } })).status
}

async function session(cookie = '') {
  return (await app.request(`${base}/api/auth/session`, { headers: { Cookie: cookie } })).json()
}

beforeEach(async () => {
  dataDir = await temporaryDir()
  app = openApp()
})

afterEach(() => void setSystemTime())

describe('ログインしていないとき', () => {
  it.each([
    ['GET', '/api/flows'],
    ['GET', '/api/events'],
    ['GET', '/api/flows/any/screenshot'],
    ['GET', '/api/flows/any/export'],
    ['POST', '/api/imports'],
    ['POST', '/api/flows/any/run'],
  ])('%s %s を断る', async (method, path) => {
    await registerPin(app)
    const response = await app.request(base + path, { method, headers: { Origin: base } })
    expect(response.status).toBe(401)
  })
})

describe('PIN の登録', () => {
  it('登録するとそのままログインし、作り直したアプリでも使える', async () => {
    expect(await session()).toEqual({ registered: false, authenticated: false })
    const cookie = await registerPin(app)
    app = openApp()
    expect(await session(cookie)).toEqual({ registered: true, authenticated: true })
    expect(await statusWith(cookie)).toBe(200)
  })

  it('2回目の登録を断り、最初の PIN を残す', async () => {
    await registerPin(app)
    expect((await submitPin(app, 'register', '999999')).status).toBe(409)
    expect((await submitPin(app, 'login')).status).toBe(200)
  })

  it.each([null, 123456, '', '12345', '1234567', '１２３４５６', '12345a'])(
    '6桁の数字でない %p を断る',
    async (pin) => {
      expect((await submitPin(app, 'register', pin)).status).toBe(400)
    },
  )

  it('PIN をそのまま保存せず、ファイルは本人だけが読める', async () => {
    await registerPin(app)
    const path = join(dataDir, '.auth.json')
    expect(await readFile(path, 'utf8')).not.toContain('012345')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it('壊れた登録情報を、新しい登録で上書きしない', async () => {
    await writeFile(join(dataDir, '.auth.json'), '{}')
    app.onError((_, c) => c.text('error', 500))
    expect((await submitPin(app, 'register')).status).toBe(500)
    expect(await readFile(join(dataDir, '.auth.json'), 'utf8')).toBe('{}')
  })
})

describe('ログイン', () => {
  it('PIN を間違えると、正しい PIN でも5秒間は受け付けない', async () => {
    await registerPin(app)
    const start = Date.now()
    setSystemTime(start)
    const statuses = await Promise.all(
      ['999999', '888888'].map(async (pin) => (await submitPin(app, 'login', pin)).status),
    )
    expect(statuses).toEqual([401, 429])
    setSystemTime(start + 4999)
    expect((await submitPin(app, 'login')).status).toBe(429)
    setSystemTime(start + 5000)
    expect((await submitPin(app, 'login')).status).toBe(200)
  })

  it('30日で切れる', async () => {
    const start = Date.now()
    setSystemTime(start)
    const cookie = await registerPin(app)
    setSystemTime(start + thirtyDaysMs - 1)
    expect(await statusWith(cookie)).toBe(200)
    setSystemTime(start + thirtyDaysMs)
    expect(await statusWith(cookie)).toBe(401)
  })

  it('書き換えた Cookie を断る', async () => {
    const cookie = await registerPin(app)
    expect(await statusWith(cookie.replace('=', '=9'))).toBe(401)
  })

  it('HTTPS の入口を通ったときだけ、Cookie を HTTPS 専用にする', async () => {
    const attributes = async (headers: Record<string, string>) =>
      (await submitPin(app, 'login', '012345', headers)).headers.get('Set-Cookie')
    await registerPin(app)
    expect(await attributes({ 'X-Forwarded-Proto': 'https' })).toContain('Secure')
    const plain = await attributes({})
    expect(plain).not.toContain('Secure')
    for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Path=/api'])
      expect(plain).toContain(attribute)
  })
})

describe('PIN の消去', () => {
  it('前のログインを無効にし、新しい PIN を登録できる', async () => {
    const cookie = await registerPin(app)
    clearPin(dataDir)
    expect(await statusWith(cookie)).toBe(401)
    const renewed = cookieOf(await submitPin(app, 'register', '654321'))
    expect(await statusWith(cookie)).toBe(401)
    expect(await statusWith(renewed)).toBe(200)
  })
})
