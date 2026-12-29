import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import OpenAI from 'openai'
import { wav } from '../src/audio'
import { createApp } from '../src/web/app'
import { createAuth } from '../src/web/auth'
import { createKeyStore } from '../src/web/keys'

let received: FormData | undefined
let status = 200
let gate: Promise<void> | undefined
const speech = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    received = await request.formData()
    await gate
    return Response.json({ text: 'こんにちは' }, { status })
  },
})
afterAll(() => speech.stop(true))

const root = mkdtempSync(join(tmpdir(), 'haas-asr-key-'))
const auth = createAuth({ dataDir: root })
const Cookie = `haas_asr_session=${await auth.setup('123456')}`
afterAll(() => rmSync(root, { recursive: true }))

let dataDir: string
let time: number
let app: ReturnType<typeof createApp>
const HOST = 'asr.example.com'
beforeEach(() => {
  received = undefined
  status = 200
  gate = undefined
  time = 1_800_000_000_000
  dataDir = mkdtempSync(join(root, 'case-'))
  app = createApp({
    speechUrl: `http://127.0.0.1:${speech.port}`,
    clientJs: '',
    css: '',
    allowedHost: HOST,
    auth,
    keys: createKeyStore({ dataDir, now: () => time }),
  })
})
afterEach(() => rmSync(dataDir, { recursive: true, force: true }))

type KeyBody = { token?: string; key: { prefix: string; enabled: boolean; createdAt: number; lastUsedAt: number | null } | null }
const manage = (path = '', method = 'POST', headers: Record<string, string> = { Origin: 'http://localhost', Cookie }) =>
  app.request(`http://localhost/api/key${path}`, { method, headers })
const keyBody = async (path = '', method = 'POST') => (await (await manage(path, method)).json()) as KeyBody
const createKey = async () => (await keyBody()).token!

const audio = (seconds = 1) => new File([wav(new Int16Array(16000 * seconds))], 'recording.wav')
const call = (token: string, fields: Record<string, string | File> = { file: audio() }, host = 'localhost') => {
  const body = new FormData()
  for (const [name, value] of Object.entries(fields)) body.set(name, value)
  return app.request(`http://${host}/v1/audio/transcriptions`, { method: 'POST', body, headers: { Authorization: `Bearer ${token}` } })
}
const errorOf = async (response: Response) => ((await response.json()) as { error: { param: string | null; code: string } }).error

test('作成したキーで、Cookie も Origin もなしに文字起こしできる', async () => {
  const token = await createKey()
  const response = await call(token, { file: audio(), model: 'whisper-1', temperature: '0', language: 'ja' })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ text: 'こんにちは' })
  expect([...received!.keys()].sort()).toEqual(['file', 'transcript_mode'])
  expect(received!.get('transcript_mode')).toBe('verbatim')
  expect((await call(token, undefined, HOST)).status).toBe(200)
})

test('OpenAI の SDK から、接続先とキーを変えるだけで使える', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
  try {
    const client = new OpenAI({ baseURL: `http://127.0.0.1:${server.port}/v1`, apiKey: await createKey(), maxRetries: 0 })
    expect((await client.audio.transcriptions.create({ model: 'whisper-1', file: audio() })).text).toBe('こんにちは')
    const wrong = new OpenAI({ baseURL: `http://127.0.0.1:${server.port}/v1`, apiKey: 'ha_wrong', maxRetries: 0 })
    const error = await wrong.audio.transcriptions.create({ model: 'whisper-1', file: audio() }).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(OpenAI.AuthenticationError)
  } finally {
    await server.stop(true)
  }
})

test('キーがない・違う・未作成のとき、またはログインの Cookie だけでは 401 になる', async () => {
  expect((await call('ha_any')).status).toBe(401)
  await createKey()
  const response = await call('ha_any')
  expect(response.status).toBe(401)
  expect((await errorOf(response)).code).toBe('invalid_api_key')
  const body = new FormData()
  body.set('file', audio())
  const cookieOnly = await app.request('http://localhost/v1/audio/transcriptions', { method: 'POST', body, headers: { Cookie, Origin: 'http://localhost' } })
  expect(cookieOnly.status).toBe(401)
  expect(received).toBeUndefined()
})

test('停止すると使えず、再開すると同じキーで使える', async () => {
  const token = await createKey()
  expect((await keyBody('/stop')).key!.enabled).toBe(false)
  expect((await call(token)).status).toBe(401)
  expect((await keyBody('/resume')).key!.enabled).toBe(true)
  expect((await call(token)).status).toBe(200)
})

test('再生成すると古いキーは使えず、停止中でも新しいキーが使える', async () => {
  const old = await createKey()
  await manage('/stop')
  const { token } = await keyBody('/regenerate')
  expect((await call(old)).status).toBe(401)
  expect((await call(token!)).status).toBe(200)
})

test('キー全体は発行時だけ返し、ファイルにも残さない', async () => {
  const token = await createKey()
  const path = join(dataDir, 'api-key.json')
  expect(readFileSync(path, 'utf8')).not.toContain(token)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  const listed = await (await manage('', 'GET')).text()
  expect(listed).not.toContain(token)
  expect(listed).not.toContain('hash')
  expect(token.startsWith((JSON.parse(listed) as KeyBody).key!.prefix)).toBe(true)
})

test('作成済みのときの作成は 409、キーがないときの停止は 404 になる', async () => {
  expect((await manage('/stop')).status).toBe(404)
  const token = await createKey()
  expect((await manage()).status).toBe(409)
  expect((await call(token)).status).toBe(200)
})

test('最終使用の時刻は、正しいキーで呼んだときだけ変わる', async () => {
  const token = await createKey()
  time += 1000
  await call('ha_wrong')
  expect((await keyBody('', 'GET')).key!.lastUsedAt).toBeNull()
  await call(token)
  expect((await keyBody('', 'GET')).key!.lastUsedAt).toBe(time)
})

test('キーの管理は、ログインしていないか別オリジンからだと拒否する', async () => {
  const token = await createKey()
  for (const path of ['', '/regenerate', '/stop', '/resume']) {
    expect((await manage(path, 'POST', { Origin: 'http://localhost' })).status).toBe(401)
    expect((await manage(path, 'POST', { Origin: 'http://example.com', Cookie })).status).toBe(403)
    expect((await manage(path, 'POST', { Origin: 'http://localhost', Authorization: `Bearer ${token}` })).status).toBe(401)
  }
  expect((await manage('', 'GET', {})).status).toBe(401)
  expect((await call(token)).status).toBe(200)
})

test('保存データが壊れているとキーは使えず、作り直せる', async () => {
  const token = await createKey()
  const path = join(dataDir, 'api-key.json')
  const stored = JSON.parse(readFileSync(path, 'utf8')) as object
  for (const broken of [{}, null, { ...stored, enabled: 'false' }, { ...stored, enabled: undefined }, { ...stored, createdAt: 'x' }]) {
    writeFileSync(path, JSON.stringify(broken))
    expect((await call(token)).status).toBe(401)
  }
  expect((await call(await createKey())).status).toBe(200)
})

test('text 形式と書き方を選べる', async () => {
  const response = await call(await createKey(), { file: audio(), response_format: 'text', transcript_mode: 'intended' })
  expect(response.headers.get('Content-Type')).toContain('text/plain')
  expect(await response.text()).toBe('こんにちは')
  expect(received!.get('transcript_mode')).toBe('intended')
})

test('対応していない指定や音声は、原因の項目を付けて返す', async () => {
  const token = await createKey()
  const cases: [Record<string, string | File>, number, string][] = [
    [{ file: audio(), response_format: 'srt' }, 400, 'response_format'],
    [{ file: audio(), stream: 'true' }, 400, 'stream'],
    [{ file: audio(), language: 'en' }, 400, 'language'],
    [{ file: audio(), transcript_mode: 'other' }, 400, 'transcript_mode'],
    [{ model: 'Haas-ja-v1.5' }, 400, 'file'],
    [{ file: new File(['not audio'], 'a.mp3') }, 400, 'file'],
    [{ file: audio(66) }, 413, 'file'],
    [{ file: new File([new Uint8Array(26 * 1024 * 1024)], 'a.wav') }, 413, 'file'],
  ]
  for (const [fields, expected, param] of cases) {
    const response = await call(token, fields)
    expect(response.status).toBe(expected as 400)
    expect((await errorOf(response)).param).toBe(param)
  }
  expect(received).toBeUndefined()
})

test('60 秒ちょうどは mp3 でも受け付け、61 秒は拒否する', async () => {
  const token = await createKey()
  const path = join(dataDir, 'minute.mp3')
  const encoder = Bun.spawn(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '60', '-write_xing', '0', path])
  expect(await encoder.exited).toBe(0)
  expect((await call(token, { file: audio(60) })).status).toBe(200)
  expect((await call(token, { file: new File([await Bun.file(path).arrayBuffer()], 'minute.mp3') })).status).toBe(200)
  expect((await call(token, { file: audio(61) })).status).toBe(413)
})

test('文字起こしサーバーの失敗は 502 になる', async () => {
  status = 500
  expect((await call(await createKey())).status).toBe(502)
})

test('同時に 2 件まで受け付け、超えた分は 429 にして、空けばまた受け付ける', async () => {
  const token = await createKey()
  let open = () => {}
  gate = new Promise((resolve) => (open = resolve))
  const running = [call(token), call(token)]
  await Bun.sleep(50)
  const rejected = await call(token)
  expect(rejected.status).toBe(429)
  expect(rejected.headers.get('Retry-After')).toBe('20')
  open()
  expect((await Promise.all(running)).map((response) => response.status)).toEqual([200, 200])
  expect((await call(token)).status).toBe(200)
  status = 500
  for (let i = 0; i < 3; i++) expect((await call(token)).status).toBe(502)
})
