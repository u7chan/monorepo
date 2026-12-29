import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/web/app'
import { createAuth } from '../src/web/auth'
import { createKeyStore } from '../src/web/keys'

const PIN = '135790'
const MINUTE = 60_000
let dataDir: string
let time: number
const now = () => time
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'haas-asr-auth-'))
  time = 1_800_000_000_000
})
afterEach(() => rmSync(dataDir, { recursive: true, force: true }))

const HOST = 'asr.example.com'
const build = (trustProxy = false) =>
  createApp({ speechUrl: 'http://127.0.0.1:1', clientJs: '', css: '', allowedHost: HOST, auth: createAuth({ dataDir, now }), keys: createKeyStore({ dataDir, now }), trustProxy })
type App = ReturnType<typeof build>

const send = (app: App, path: string, pin: unknown, { address = '192.0.2.1', url = 'http://localhost', ...headers }: Record<string, string> = {}) =>
  app.request(
    `${url}/api/auth/${path}`,
    {
      method: 'POST',
      headers: { Origin: url.replace(`http://${HOST}`, `https://${HOST}`), 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ pin }),
    },
    { requestIP: () => ({ address, port: 1, family: 'IPv4' }) },
  )
const cookieOf = (response: Response) => response.headers.get('Set-Cookie')!.split(';')[0]
const state = async (app: App, Cookie = '') =>
  ((await (await app.request('http://localhost/api/auth/session', { headers: { Cookie } })).json()) as { state: string }).state

test('初回に PIN を登録するとログイン済みになり、二度目の登録は拒否する', async () => {
  const app = build()
  expect(await state(app)).toBe('setup_required')
  const response = await send(app, 'setup', PIN)
  expect(response.status).toBe(204)
  expect(await state(app, cookieOf(response))).toBe('authenticated')
  expect(await state(app)).toBe('login_required')
  expect((await send(app, 'setup', '246810')).status).toBe(409)
  expect((await send(app, 'login', '246810')).status).toBe(401)
})

test('同時に登録しても、成功するのは 1 件だけ', async () => {
  const app = build()
  const statuses = (await Promise.all([send(app, 'setup', PIN), send(app, 'setup', '246810')])).map(({ status }) => status)
  expect(statuses.sort()).toEqual([204, 409])
})

test('PIN はハッシュで、所有者だけが読めるファイルに保存する', async () => {
  await send(build(), 'setup', PIN)
  const path = join(dataDir, 'auth.json')
  expect(readFileSync(path, 'utf8')).not.toContain(PIN)
  expect(statSync(path).mode & 0o777).toBe(0o600)
})

test('6 桁の数字でない PIN は 400 になる', async () => {
  const app = build()
  for (const pin of ['12345', '1234567', 'abcdef', 123456, undefined]) expect((await send(app, 'setup', pin)).status).toBe(400)
  expect(await state(app)).toBe('setup_required')
})

test('ログインしていなければ、文字起こしもモデル情報も 401 になる', async () => {
  const app = build()
  const statuses = async (Cookie: string) => [
    (await app.request('http://localhost/api/model', { headers: { Cookie } })).status,
    (await app.request('http://localhost/api/transcribe', { method: 'POST', headers: { Origin: 'http://localhost', Cookie } })).status,
  ]
  expect(await statuses('')).toEqual([401, 401])
  const cookie = cookieOf(await send(app, 'setup', PIN))
  expect(await statuses('')).toEqual([401, 401])
  expect(await statuses(cookie)).toEqual([502, 400])
  expect(await statuses(cookie.replace(/=\d/, '=9'))).toEqual([401, 401])
})

test('ログインは再起動後も 30 日間続き、その後は切れる', async () => {
  const cookie = cookieOf(await send(build(), 'setup', PIN))
  const restarted = build()
  time += 30 * 24 * 60 * MINUTE - 1
  expect(await state(restarted, cookie)).toBe('authenticated')
  time += 1
  expect(await state(restarted, cookie)).toBe('login_required')
})

test('5 回間違えると 15 分間は正しい PIN も拒否し、別の接続元には影響しない', async () => {
  const app = build()
  await send(app, 'setup', PIN)
  const wrong = await Promise.all(Array.from({ length: 8 }, () => send(app, 'login', '000000')))
  expect(wrong.map(({ status }) => status).sort()).toEqual([401, 401, 401, 401, 401, 429, 429, 429])
  const locked = await send(app, 'login', PIN)
  expect(locked.status).toBe(429)
  expect(locked.headers.get('Retry-After')).toBe('900')
  expect((await send(app, 'login', PIN, { address: '192.0.2.2' })).status).toBe(204)
  time += 15 * MINUTE
  expect((await send(app, 'login', PIN)).status).toBe(204)
})

test('間隔を空けて間違えても、5 回目の失敗から 15 分間ロックする', async () => {
  const app = build()
  await send(app, 'setup', PIN)
  expect((await send(app, 'login', '000000')).status).toBe(401)
  time += 14 * MINUTE
  for (let i = 0; i < 4; i++) expect((await send(app, 'login', '000000')).status).toBe(401)
  time += 2 * MINUTE
  const locked = await send(app, 'login', PIN)
  expect(locked.status).toBe(429)
  expect(locked.headers.get('Retry-After')).toBe(String(13 * 60))
  time += 13 * MINUTE - 1
  expect((await send(app, 'login', PIN)).status).toBe(429)
  time += 1
  for (let i = 0; i < 4; i++) expect((await send(app, 'login', '000000')).status).toBe(401)
  expect((await send(app, 'login', PIN)).status).toBe(204)
})

test('ログインに成功すると、失敗回数を数え直す', async () => {
  const app = build()
  await send(app, 'setup', PIN)
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 4; i++) expect((await send(app, 'login', '000000')).status).toBe(401)
    expect((await send(app, 'login', PIN)).status).toBe(204)
  }
})

test('X-Forwarded-For は信頼する設定のときだけ、末尾の値を接続元として使う', async () => {
  await send(build(), 'setup', PIN)
  const lastStatus = async (app: App, header: (i: number) => string) => {
    let status = 0
    for (let i = 0; i < 6; i++) status = (await send(app, 'login', '000000', { 'X-Forwarded-For': header(i) })).status
    return status
  }
  expect(await lastStatus(build(), (i) => `198.51.100.${i}`)).toBe(429)
  expect(await lastStatus(build(true), (i) => `198.51.100.${i}`)).toBe(401)
  expect(await lastStatus(build(true), (i) => `198.51.100.${i}, 203.0.113.1`)).toBe(429)
})

test('Cookie は HttpOnly で、HTTPS のプロキシ経由なら Secure も付く', async () => {
  const app = build()
  const local = (await send(app, 'setup', PIN)).headers.get('Set-Cookie')!
  expect(local).toContain('HttpOnly')
  expect(local).toContain('SameSite=Lax')
  expect(local).not.toContain('Secure')
  expect((await send(app, 'login', PIN, { url: `http://${HOST}` })).headers.get('Set-Cookie')).toContain('Secure')
})

test('ログアウトで Cookie を消し、別オリジンからの操作は拒否する', async () => {
  const app = build()
  expect((await send(app, 'setup', PIN, { Origin: 'http://example.com' })).status).toBe(403)
  expect((await send(app, 'logout', undefined)).headers.get('Set-Cookie')).toContain('Max-Age=0')
})

test('保存データが壊れていたら、登録し直させずに 503 で止める', async () => {
  const app = build()
  for (const content of ['', '{}', '{"pinHash":"x","sessionKey":"y"}']) {
    writeFileSync(join(dataDir, 'auth.json'), content)
    expect(await state(app)).toBe('broken')
    expect((await send(app, 'login', PIN)).status).toBe(503)
    expect((await send(app, 'setup', PIN)).status).toBe(409)
    expect((await app.request('http://localhost/api/model')).status).toBe(503)
  }
})

test('署名鍵が正常でも PIN のハッシュが壊れていれば、ログイン済みでも 503 になる', async () => {
  const app = build()
  const Cookie = cookieOf(await send(app, 'setup', PIN))
  const path = join(dataDir, 'auth.json')
  const stored = JSON.parse(readFileSync(path, 'utf8')) as { pinHash: string; sessionKey: string }
  for (const pinHash of ['$argon2id$', stored.pinHash.slice(0, -1), stored.pinHash.replace('m=', 'x=')]) {
    writeFileSync(path, JSON.stringify({ ...stored, pinHash }))
    expect(await state(app, Cookie)).toBe('broken')
    expect((await send(app, 'login', PIN)).status).toBe(503)
    expect((await app.request('http://localhost/api/model', { headers: { Cookie } })).status).toBe(503)
  }
})

test('復号できないハッシュは 503 になり、誤入力には数えず、それまでの誤入力は残す', async () => {
  const app = build()
  await send(app, 'setup', PIN)
  const path = join(dataDir, 'auth.json')
  const valid = readFileSync(path, 'utf8')
  const stored = JSON.parse(valid) as { pinHash: string; sessionKey: string }
  for (let i = 0; i < 3; i++) expect((await send(app, 'login', '000000')).status).toBe(401)

  writeFileSync(path, JSON.stringify({ ...stored, pinHash: `${stored.pinHash.slice(0, -1)}/` }))
  for (let i = 0; i < 6; i++) expect((await send(app, 'login', PIN)).status).toBe(503)

  writeFileSync(path, valid)
  expect((await send(app, 'login', '000000')).status).toBe(401)
  expect((await send(app, 'login', PIN)).status).toBe(204)

  for (let i = 0; i < 4; i++) expect((await send(app, 'login', '000000')).status).toBe(401)
  writeFileSync(path, JSON.stringify({ ...stored, pinHash: `${stored.pinHash.slice(0, -1)}/` }))
  expect((await send(app, 'login', PIN)).status).toBe(503)
  writeFileSync(path, valid)
  expect((await send(app, 'login', '000000')).status).toBe(401)
  expect((await send(app, 'login', PIN)).status).toBe(429)
})
