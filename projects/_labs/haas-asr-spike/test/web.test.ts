import { afterAll, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { wav } from '../src/audio'
import { createApp } from '../src/web/app'
import { createAuth } from '../src/web/auth'
import { createKeyStore } from '../src/web/keys'
import { buildAssets } from '../src/web/build'
import { loudness } from '../src/web/waveform'

let received: FormData | undefined
let status = 200
const recognition = {
  version: '0.20.3',
  speech: {
    name: 'Haas-ja-v1.5',
    task: 'recognition',
    size_label: '629M',
    weight_type: 'Q8_0',
    architecture: 'fastconformer',
    device: 'CPU',
    threads: 4,
    file_bytes: 683840800,
    license: 'Apache-2.0',
    source: { repository: 'https://huggingface.co/third-intelligence/Haas-ja-v1.5' },
  },
}
let models: unknown[] = []
const speech = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname === '/v1/models') return Response.json({ data: models }, { status })
    received = await request.formData()
    return Response.json(status === 200 ? { text: 'こんにちは' } : { error: {} }, { status })
  },
})
const dataDir = mkdtempSync(join(tmpdir(), 'haas-asr-test-'))
const auth = createAuth({ dataDir })
const keys = createKeyStore({ dataDir })
const Cookie = `haas_asr_session=${await auth.setup('123456')}`
afterAll(async () => {
  await speech.stop(true)
  rmSync(dataDir, { recursive: true })
})
beforeEach(() => {
  received = undefined
  status = 200
  models = [{ version: '0.20.3', speech: { task: 'detection' } }, recognition]
})

const app = createApp({ speechUrl: `http://127.0.0.1:${speech.port}`, clientJs: '', css: '', auth, keys })
const post = (seconds: number, mode = 'verbatim', url = 'http://localhost', origin = url, target = app) => {
  const body = new FormData()
  body.set('file', new File([wav(new Int16Array(16000 * seconds))], 'recording'))
  body.set('mode', mode)
  return target.request(`${url}/api/transcribe`, { method: 'POST', body, headers: { Origin: origin, Cookie } })
}

test('録音を WAV にして分割指定なしで渡し、結果と時間を返す', async () => {
  const response = await post(1, 'intended')
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ text: 'こんにちは', audioSeconds: 1 })
  expect(received!.get('transcript_mode')).toBe('intended')
  expect(received!.has('chunking_strategy')).toBe(false)
  expect(await (received!.get('file') as File).slice(0, 4).text()).toBe('RIFF')
})

test('60 秒は受け付け、上限を明らかに超える録音は拒否する', async () => {
  expect((await post(60)).status).toBe(200)
  received = undefined
  expect((await post(66)).status).toBe(413)
  expect(received).toBeUndefined()
})

test('空の音声・読めない音声・不正な書き方は 400 になる', async () => {
  expect((await post(0)).status).toBe(400)
  expect((await post(1, 'other')).status).toBe(400)
  const body = new FormData()
  body.set('file', new File(['not audio'], 'recording'))
  body.set('mode', 'verbatim')
  expect((await app.request('http://localhost/api/transcribe', { method: 'POST', body, headers: { Origin: 'http://localhost', Cookie } })).status).toBe(400)
})

test('別オリジンと localhost 以外の Host からは使えない', async () => {
  expect((await post(1, 'verbatim', 'http://localhost', 'http://example.com')).status).toBe(403)
  expect((await post(1, 'verbatim', 'http://example.com')).status).toBe(403)
})

test('許可したホスト名だけ、HTTPS のプロキシ経由で使える', async () => {
  const allowedHost = 'asr.example.com'
  const proxied = createApp({ speechUrl: `http://127.0.0.1:${speech.port}`, clientJs: '', css: '', auth, keys, allowedHost })
  const from = (host: string, origin: string, target = proxied) => post(1, 'verbatim', `http://${host}`, origin, target)
  expect((await from(allowedHost, `https://${allowedHost}`)).status).toBe(200)
  expect((await from('localhost', 'http://localhost')).status).toBe(200)
  expect((await from(allowedHost, 'https://other.example.com')).status).toBe(403)
  expect((await from(allowedHost, `http://${allowedHost}`)).status).toBe(403)
  expect((await from('localhost', `https://${allowedHost}`)).status).toBe(403)
  expect((await from('other.example.com', 'https://other.example.com')).status).toBe(403)
  expect((await from(allowedHost, `https://${allowedHost}`, app)).status).toBe(403)
})

test('文字起こしサーバーの失敗と未起動は 502 になる', async () => {
  status = 500
  expect((await post(1)).status).toBe(502)
  const down = createApp({ speechUrl: 'http://127.0.0.1:1', clientJs: '', css: '', auth, keys })
  expect((await post(1, 'verbatim', 'http://localhost', 'http://localhost', down)).status).toBe(502)
})

test('サーバーが読み込んでいる音声認識モデルの情報を返す', async () => {
  const response = await app.request('http://localhost/api/model', { headers: { Cookie } })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    name: 'Haas-ja-v1.5',
    parameters: '629M',
    quantization: 'Q8_0',
    architecture: 'fastconformer',
    device: 'CPU',
    threads: 4,
    fileBytes: 683840800,
    license: 'Apache-2.0',
    engine: 'speech.cpp 0.20.3',
    source: 'https://huggingface.co/third-intelligence/Haas-ja-v1.5',
  })
})

test('配布ページが http(s) の URL でない、または欠けているとき、リンクだけを省いて返す', async () => {
  const sources = [{ repository: 'javascript:alert(1)' }, { repository: 'data:text/html,x' }, { repository: 'not a url' }, {}, undefined]
  for (const source of sources) {
    models = [{}, { ...recognition, speech: { ...recognition.speech, source, file_bytes: undefined } }]
    const response = await app.request('http://localhost/api/model', { headers: { Cookie } })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({ name: 'Haas-ja-v1.5', device: 'CPU' })
    expect(body).not.toHaveProperty('source')
    expect(body).not.toHaveProperty('fileBytes')
  }
})

test('音声認識モデルがない、またはサーバーが失敗したとき、モデル情報は 502 になる', async () => {
  models = []
  expect((await app.request('http://localhost/api/model', { headers: { Cookie } })).status).toBe(502)
  models = [recognition]
  status = 500
  expect((await app.request('http://localhost/api/model', { headers: { Cookie } })).status).toBe(502)
})

test('画面のスクリプトをビルドできる', async () => {
  expect((await buildAssets()).clientJs.length).toBeGreaterThan(1000)
})

test('波形の高さは無音で 0、声の大きさに応じて上がり、1 を超えない', () => {
  const at = (amplitude: number) => loudness(new Float32Array(100).fill(amplitude))
  expect(at(0)).toBe(0)
  expect(at(0.01)).toBeCloseTo(0.4)
  expect(at(0.1)).toBeCloseTo(0.8)
  expect(at(1)).toBe(1)
})

test('Origin がない POST や、Sec-Fetch-Site だけが同一オリジンの POST は拒否する', async () => {
  const send = (headers: Record<string, string>) => app.request('http://localhost/api/transcribe', { method: 'POST', headers })
  expect((await send({})).status).toBe(403)
  expect((await send({ Origin: 'http://example.com', 'Sec-Fetch-Site': 'same-origin' })).status).toBe(403)
})

test('画面が参照するアイコンとマニフェストを、宣言した大きさの PNG として配信する', async () => {
  const page = await (await app.request('http://localhost/')).text()
  const manifest = await app.request('http://localhost/manifest.webmanifest')
  expect(page).toContain('rel="manifest" href="/manifest.webmanifest"')
  expect(manifest.headers.get('Content-Type')).toBe('application/manifest+json')
  const { icons } = (await manifest.json()) as { icons: { src: string; sizes: string }[] }
  for (const { src, sizes } of [...icons, { src: '/apple-touch-icon.png', sizes: '180x180' }]) {
    const response = await app.request(`http://localhost${src}`)
    expect(response.status).toBe(200)
    const view = new DataView(await response.arrayBuffer())
    expect(`${view.getUint32(16)}x${view.getUint32(20)}`).toBe(sizes)
  }
  expect((await app.request('http://localhost/favicon.svg')).headers.get('Content-Type')).toBe('image/svg+xml')
})
