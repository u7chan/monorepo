import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { chmod, mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createApp } from '../src/server/app'
import type { FlowList } from '../src/shared/types'
import {
  demoFlowSource,
  demoSecrets,
  registerPin,
  serve,
  serveDemoSite,
  temporaryDir,
} from './helpers'

const base = 'http://127.0.0.1:3000'
let site: ReturnType<typeof serveDemoSite>
let flowsDir: string
let dataDir: string
let app: ReturnType<typeof createApp>
let cookie: string

function openApp(secrets: Record<string, string> = demoSecrets, hostname = '127.0.0.1') {
  return createApp({ hostname, flowsDir, dataDir, secrets, stepTimeoutMs: 1500 })
}

function request(path: string, init: RequestInit = {}) {
  return app.request(base + path, { ...init, headers: { ...init.headers, Cookie: cookie } })
}

async function list(): Promise<FlowList> {
  return (await request('/api/flows')).json() as Promise<FlowList>
}

function requestRun(id: string, origin = base) {
  return request(`/api/flows/${id}/run`, {
    method: 'POST',
    headers: { Origin: origin },
  })
}

async function runToEnd(id: string) {
  const before = (await list()).flows.find((flow) => flow.id === id)?.lastRun?.startedAt
  expect((await requestRun(id)).status).toBe(202)
  while (true) {
    const flow = (await list()).flows.find((item) => item.id === id)!
    if (flow.lastRun && flow.lastRun.startedAt !== before) return flow
    await Bun.sleep(50)
  }
}

beforeAll(() => {
  site = serveDemoSite()
})

afterAll(() => site.stop())

beforeEach(async () => {
  flowsDir = await temporaryDir()
  dataDir = await temporaryDir()
  await writeFile(join(flowsDir, 'mypage.yaml'), await demoFlowSource('mypage', site.origin))
  app = openApp()
  cookie = await registerPin(app)
})

describe('フローの一覧', () => {
  it('壊れた定義と重複した id を、正しいフローと分けて返す', async () => {
    await writeFile(join(flowsDir, 'broken.yaml'), 'id: broken')
    await writeFile(join(flowsDir, 'same-id.yaml'), await demoFlowSource('mypage', site.origin))
    const { flows, problems } = await list()
    expect(flows.map(({ id }) => id)).toEqual(['demo-mypage'])
    expect(problems.map(({ file }) => file)).toEqual(['broken.yaml', 'same-id.yaml'])
  })

  it('読めないものが混ざっていても、ほかのフローを返す', async () => {
    await mkdir(join(flowsDir, 'folder.yaml'))
    await symlink(join(flowsDir, 'missing'), join(flowsDir, 'link.yaml'))
    const { flows, problems } = await list()
    expect(flows).toHaveLength(1)
    expect(problems).toEqual([
      { file: 'folder.yaml', message: 'ファイルを読めません' },
      { file: 'link.yaml', message: 'ファイルを読めません' },
    ])
  })

  it('フォルダーがなければ空の一覧を返す', async () => {
    flowsDir = join(flowsDir, 'missing')
    app = openApp()
    expect(await list()).toEqual({ flows: [], problems: [] })
  })
})

describe('実行', () => {
  it('取得した値を保存し、作り直したアプリからも読める', async () => {
    await runToEnd('demo-mypage')
    app = openApp()
    expect((await list()).flows[0]?.lastSuccess?.values).toEqual({
      会員ランク: 'ゴールド',
      ポイント: 12480,
    })
  })

  it('失敗しても前回取得した値を残し、画面の画像を返す', async () => {
    await runToEnd('demo-mypage')
    const failing = await demoFlowSource('login-failure', site.origin)
    await writeFile(
      join(flowsDir, 'mypage.yaml'),
      failing.replace('demo-login-failure', 'demo-mypage'),
    )
    const flow = await runToEnd('demo-mypage')
    expect(flow.lastRun).toMatchObject({ status: 'failed', step: 4, hasScreenshot: true })
    expect(flow.lastSuccess?.values).toMatchObject({ ポイント: 12480 })
    const image = await request('/api/flows/demo-mypage/screenshot')
    expect(image.headers.get('Content-Type')).toBe('image/png')
  })

  it('シークレットを保存せず、ファイルは本人だけが読める', async () => {
    await runToEnd('demo-mypage')
    for (const file of await readdir(dataDir)) {
      const path = join(dataDir, file)
      const text = await readFile(path, 'utf8')
      for (const secret of Object.values(demoSecrets)) expect(text).not.toContain(secret)
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    }
  })

  it('実行中の追加の要求を断る', async () => {
    const finished = runToEnd('demo-mypage')
    await Bun.sleep(50)
    expect((await requestRun('demo-mypage')).status).toBe(409)
    await finished
  })

  it('環境変数が足りなければ、変数名を示して断る', async () => {
    app = openApp({ DEMO_ID: 'demo-user' })
    const response = await requestRun('demo-mypage')
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: '環境変数が設定されていません: DEMO_PASSWORD',
    })
  })

  it('知らないフローには 404 を返す', async () => {
    expect((await requestRun('unknown')).status).toBe(404)
  })
})

describe('実行ログ', () => {
  it('開いたページと、値を取り出した要素の HTML を手順ごとに残す', async () => {
    const log = (await runToEnd('demo-mypage')).lastRun!.log!
    expect(log).toHaveLength(6)
    expect(log[0]?.details).toEqual([`200 ${site.origin}/login「ダミー会員サイト」`])
    expect(log[5]?.details).toEqual([
      '「会員ランク」を探す場所: .rank',
      '<span class="rank">ゴールド</span>',
      '「ポイント」を探す場所: .point-value',
      '<span class="point-value">12,480 pt</span>',
    ])
    for (const { ms } of log) expect(ms).toBeGreaterThanOrEqual(0)
  })

  it('要素の HTML に含まれるシークレットを伏せる', async () => {
    const source = await demoFlowSource('mypage', site.origin)
    await writeFile(join(flowsDir, 'mypage.yaml'), source.replace('.rank', '.member-id'))
    const { lastRun } = await runToEnd('demo-mypage')
    expect(lastRun?.log?.[5]?.details[1]).toBe('<span class="member-id">***</span>')
  })

  it.each([
    ['エンコードした', '秘密/a@b', '%E7%A7%98%E5%AF%86%2Fa%40b'],
    ['% を含むまま書いた', 'abc%2Bdef%3D', 'abc%2Bdef%3D'],
  ])('%sシークレットが URL にあれば、手順と詳細の両方で伏せる', async (_, secret, path) => {
    const page = serve(
      () => new Response('<p>着いた</p>', { headers: { 'Content-Type': 'text/html' } }),
    )
    const source = `id: url
name: URL
baseUrl: ${page.origin}
steps:
  - goto: /${path}
  - waitForUrl: /${path}
  - fill: { label: ID, secret: DEMO_ID }`
    await writeFile(join(flowsDir, 'url.yaml'), source)
    app = openApp({ DEMO_ID: secret })
    const { lastRun } = await runToEnd('url')
    await page.stop()
    expect(lastRun?.steps.slice(0, 2)).toEqual(['/*** を開く', '/*** に移るのを待つ'])
    expect(lastRun?.log?.slice(0, 2).map(({ details }) => details)).toEqual([
      [`200 ${page.origin}/***「」`],
      [`${page.origin}/***`],
    ])
  })

  it('失敗したときも、どこを探していたかを残す', async () => {
    const source = await demoFlowSource('mypage', site.origin)
    await writeFile(join(flowsDir, 'mypage.yaml'), source.replace('.rank', '.missing'))
    const { lastRun } = await runToEnd('demo-mypage')
    expect(lastRun?.status).toBe('failed')
    expect(lastRun?.log?.at(-1)?.details).toEqual(['「会員ランク」を探す場所: .missing'])
  })
})

describe('画面からの追加と削除', () => {
  const send = (method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const prices = (extra = {}) => ({
    url: `${site.origin}/prices`,
    name: '店頭価格',
    fields: [{ name: 'トマト', css: 'tr:nth-of-type(1) > td.price' }],
    ...extra,
  })

  it('選んだ値をフローとして保存し、実行して、削除できる', async () => {
    const view = await (await send('POST', '/api/pages', { url: prices().url })).json()
    expect(view).toMatchObject({ title: 'ダミー会員サイト' })
    const saved = await send('POST', '/api/flows', prices())
    expect(saved.status).toBe(201)
    const { id } = (await saved.json()) as { id: string }
    expect((await runToEnd(id)).lastSuccess?.values).toEqual({ トマト: '128円' })
    expect((await send('DELETE', `/api/flows/${id}`)).status).toBe(200)
    expect(await readdir(flowsDir)).toEqual(['mypage.yaml'])
    expect((await readdir(dataDir)).filter((name) => name.startsWith(id))).toEqual([])
  })

  it.each([
    ['値がない', { fields: [] }],
    ['値の名前が重なっている', { fields: [1, 2].map(() => ({ name: 'a', css: 'p' })) }],
    ['フローの名前がない', { name: ' ' }],
    ['http でない URL', { url: 'file:///etc/passwd' }],
  ])('%sものは保存しない', async (_, extra) => {
    expect((await send('POST', '/api/flows', prices(extra))).status).toBe(400)
    expect(await readdir(flowsDir)).toEqual(['mypage.yaml'])
  })

  it('http でない URL は開かない', async () => {
    expect((await send('POST', '/api/pages', { url: 'file:///etc/passwd' })).status).toBe(400)
  })

  it('開けないページは理由を返す', async () => {
    const response = await send('POST', '/api/pages', { url: `${site.origin}/unknown` })
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({
      error: 'ページを開けませんでした: ページが 404 を返しました',
    })
  })

  // root は権限を無視して書き込めるため、CI のコンテナでは確かめられない
  it.skipIf(process.getuid?.() === 0)('フォルダーに書き込めなければ、そう伝える', async () => {
    await chmod(flowsDir, 0o500)
    const response = await send('POST', '/api/flows', prices())
    await chmod(flowsDir, 0o700)
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'フローを置くフォルダーに書き込めません' })
  })

  it('実行中のフローは削除しない', async () => {
    const finished = runToEnd('demo-mypage')
    await Bun.sleep(50)
    expect((await send('DELETE', '/api/flows/demo-mypage')).status).toBe(409)
    await finished
    expect(await readdir(flowsDir)).toEqual(['mypage.yaml'])
  })
})

describe('進捗の配信', () => {
  it('ステップの進みと完了を順に送る', async () => {
    const response = await request('/api/events')
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    await requestRun('demo-mypage')
    let received = ''
    while (!/"step":5.*data: null/s.test(received)) received += (await reader.read()).value
    await reader.cancel()
    expect(received).toStartWith('data: null')
    const steps = [...received.matchAll(/"step":(\d+),"status":"running"/g)].map((m) => m[1])
    expect(steps).toEqual(['0', '1', '2', '3', '4', '5'])
  })
})

describe('外部サイトからの要求', () => {
  it('別のサイトから送られた実行の要求を断る', async () => {
    const response = await requestRun('demo-mypage', 'https://evil.example')
    expect(response.status).toBe(403)
  })

  it('手元だけで待ち受けるときは、別のホスト名での要求を断る', async () => {
    expect((await app.request('http://evil.example/')).status).toBe(403)
    app = openApp(demoSecrets, '0.0.0.0')
    expect((await app.request('http://browser-flow.example/')).status).toBe(200)
  })
})
