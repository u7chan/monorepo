import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readPageEvents } from '../src/client/editor/page-events'
import { createApp } from '../src/server/app'
import type { FlowList, PageAction, PageControl, PageFlow, Run } from '../src/shared/types'
import { demoCredentials, registerDemoAccounts } from '../demo/accounts'
import { createCredentials } from '../src/server/credentials/credentials'
import { createSecretKey } from '../src/server/credentials/secret-key'
import {
  click,
  demoFlow,
  fillSecret,
  flowWith,
  readView,
  registerPin,
  serve,
  serveDemoSite,
  servePage,
  temporaryDir,
} from './helpers'

const base = 'http://127.0.0.1:3000'
let site: ReturnType<typeof serveDemoSite>
let flowsDir: string
let dataDir: string
let app: ReturnType<typeof createApp>
let cookie: string

function openApp(hostname = '127.0.0.1') {
  return createApp({
    hostname,
    flowsDir,
    dataDir,
    keysDir: join(dataDir, 'keys'),
    stepTimeoutMs: 1500,
  })
}

const pathOf = (id: string) => join(flowsDir, `${id}.json`)

const writeFlow = (id: string, flow: PageFlow) => writeFile(pathOf(id), JSON.stringify(flow))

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

async function startRun(id: string) {
  const before = (await list()).flows.find((flow) => flow.id === id)?.lastRun?.startedAt
  expect((await requestRun(id)).status).toBe(202)
  return async () => {
    while (true) {
      const flow = (await list()).flows.find((item) => item.id === id)!
      if (flow.lastRun && flow.lastRun.startedAt !== before) return flow
      await Bun.sleep(50)
    }
  }
}

async function runToEnd(id: string) {
  const finish = await startRun(id)
  return finish()
}

beforeAll(() => {
  site = serveDemoSite()
})

afterAll(() => site.stop())

beforeEach(async () => {
  flowsDir = await temporaryDir()
  dataDir = await temporaryDir()
  await writeFlow('demo-mypage', await demoFlow('demo-mypage', site.origin))
  await registerDemoAccounts(dataDir, join(dataDir, 'keys'), site.origin)
  app = openApp()
  cookie = await registerPin(app)
})

describe('フローの一覧', () => {
  it('壊れた定義と使えないファイル名を、正しいフローと分けて返す', async () => {
    await writeFile(pathOf('broken'), '{')
    await writeFile(pathOf('empty'), 'null')
    await writeFlow('Bad_name', await demoFlow('demo-mypage', site.origin))
    const { flows, problems } = await list()
    expect(flows.map(({ id }) => id)).toEqual(['demo-mypage'])
    expect(problems).toEqual([
      { file: 'Bad_name.json', message: 'ファイル名は英小文字、数字、ハイフンにしてください' },
      { file: 'broken.json', message: 'JSON を読めません' },
      { file: 'empty.json', message: 'フローの内容が正しくありません' },
    ])
  })

  it('読めないものが混ざっていても、ほかのフローを返す', async () => {
    await mkdir(join(flowsDir, 'folder.json'))
    await symlink(join(flowsDir, 'missing'), join(flowsDir, 'link.json'))
    const { flows, problems } = await list()
    expect(flows).toHaveLength(1)
    expect(problems).toEqual([
      { file: 'folder.json', message: 'ファイルを読めません' },
      { file: 'link.json', message: 'ファイルを読めません' },
    ])
  })

  it('フォルダーがなければ空の一覧を返す', async () => {
    flowsDir = join(flowsDir, 'missing')
    app = openApp()
    expect(await list()).toMatchObject({ flows: [], drafts: [], problems: [] })
  })
})

describe('並び順', () => {
  const send = (method: string, path: string, body: unknown) =>
    request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const shownIds = async () => (await list()).flows.map(({ id }) => id)

  beforeEach(async () => {
    const flow = await demoFlow('demo-mypage', site.origin)
    for (const id of ['a', 'b']) await writeFlow(id, flow)
  })

  it('変えた順番を、起動し直しても保つ', async () => {
    expect(await shownIds()).toEqual(['a', 'b', 'demo-mypage'])
    const ids = ['demo-mypage', 'a', 'b']
    expect((await send('PUT', '/api/flow-order', { ids })).status).toBe(200)
    app = openApp()
    expect(await shownIds()).toEqual(ids)
  })

  it('画面から追加したフローと取り込んだフローを、追加した順に末尾へ置く', async () => {
    const added: string[] = []
    for (let count = 0; count < 3; count++) {
      const page = { url: `${site.origin}/prices`, name: '価格', actions: [] }
      const fields = [{ name: 'トマト', css: 'td' }]
      const saved = await send('POST', '/api/flows', { ...page, fields })
      const source = await readFile(pathOf('a'), 'utf8')
      const imported = await send('POST', '/api/imports', { source })
      for (const response of [saved, imported])
        added.push(((await response.json()) as { id: string }).id)
    }
    expect(await shownIds()).toEqual(['a', 'b', 'demo-mypage', ...added])
  })

  it('消えたフローや知らないフローがあっても、残りの順番を保つ', async () => {
    await send('PUT', '/api/flow-order', { ids: ['b', 'missing', 'a'] })
    await rm(pathOf('b'))
    expect(await shownIds()).toEqual(['a', 'demo-mypage'])
  })

  it('並び順のファイルが壊れていても、一覧を返す', async () => {
    await writeFile(join(dataDir, '.order.json'), '{')
    expect(await shownIds()).toEqual(['a', 'b', 'demo-mypage'])
  })

  it.each([[{}], [{ ids: 'a' }], [{ ids: [1] }], [{ ids: ['../a'] }]])(
    '正しくない並び順 %j を断る',
    async (body) => {
      expect((await send('PUT', '/api/flow-order', body)).status).toBe(400)
    },
  )
})

describe('下書き', () => {
  const content = {
    url: 'https://example.com/a',
    name: '',
    steps: [
      { kind: 'click', target: { by: 'css', css: 'button' }, label: '絞り込む', text: '' },
      { kind: 'fill', target: null, label: '', text: '' },
    ],
    fields: [{ name: '', css: 'p' }],
  }
  const saveDraft = (
    id: unknown,
    body: unknown = content,
    version: string | null = null,
    flow: unknown = null,
  ) =>
    request('/api/drafts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, version, base: flow, content: body }),
    })

  const saved = (response: Response) => response.json() as Promise<{ id: string; savedAt: string }>
  const removeDraft = (id: string, version: string) =>
    request(`/api/drafts/${id}?version=${encodeURIComponent(version)}`, {
      method: 'DELETE',
      headers: { Origin: base },
    })

  it('設定の終わっていない内容を残し、上書きして、削除できる', async () => {
    const { id, savedAt } = await saved(await saveDraft(null))
    app = openApp()
    expect((await list()).drafts).toMatchObject([{ ...content, id }])
    const updated = await saved(await saveDraft(id, { ...content, name: '価格' }, savedAt))
    expect((await list()).drafts).toMatchObject([{ id, name: '価格' }])
    expect((await stat(join(dataDir, 'drafts', `${id}.json`))).mode & 0o777).toBe(0o600)
    expect((await removeDraft(id, updated.savedAt)).status).toBe(200)
    expect((await list()).drafts).toEqual([])
  })

  it('途中で開く URL を、入れている途中のものも含めて残す', async () => {
    const step = { kind: 'goto', target: null, label: '', text: 'https:/', credential: null }
    await saveDraft(null, { ...content, steps: [step] })
    app = openApp()
    expect((await list()).drafts).toMatchObject([{ steps: [step] }])
  })

  it('オブジェクトのキーを、付けている途中の空のものも含めて残す', async () => {
    const empty = { target: null, label: '', text: '', credential: null, fields: [] }
    const grouped = { ...content, steps: [{ kind: 'extract', ...empty, group: '' }], group: 'user' }
    await saveDraft(null, grouped)
    app = openApp()
    expect((await list()).drafts).toMatchObject([grouped])
    expect((await saveDraft(null, { ...content, group: 1 })).status).toBe(400)
  })

  it('別の画面で更新された下書きを、古い版から上書きも削除もしない', async () => {
    const { id, savedAt } = await saved(await saveDraft(null))
    const names = ['画面 A', '画面 B']
    const statuses = await Promise.all(
      names.map(async (name) => (await saveDraft(id, { ...content, name }, savedAt)).status),
    )
    expect(statuses.toSorted()).toEqual([200, 409])
    expect((await removeDraft(id, savedAt)).status).toBe(409)
    expect((await saveDraft(id)).status).toBe(409)
    expect((await list()).drafts).toMatchObject([{ id, name: names[statuses.indexOf(200)] }])
  })

  it('編集を始めたときのフローを残し、形の違うものは断る', async () => {
    const flow = {
      url: 'https://example.com/a',
      name: '価格',
      description: '',
      actions: [{ kind: 'click', target: { by: 'css', css: 'button' } }],
      fields: [{ name: '価格', css: 'p' }],
      screenshots: true,
    }
    expect((await saveDraft('prices', content, null, flow)).status).toBe(200)
    app = openApp()
    expect((await list()).drafts.map((draft) => draft.base as unknown)).toEqual([flow])
    expect((await saveDraft(null, content, null, { ...flow, url: 1 })).status).toBe(400)
  })

  it('フローとして保存しても ID を変えず、同じ ID のファイルがあれば上書きしない', async () => {
    const flow = {
      url: content.url,
      name: '価格',
      actions: [],
      fields: [{ name: '価格', css: 'p' }],
    }
    const saveFlow = (draft: string) =>
      request(`/api/flows?draft=${draft}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(flow),
      })
    const { id } = await saved(await saveDraft(null))
    expect(id).toMatch(/^[0-9a-f]{8}$/)
    const path = pathOf(id)
    await mkdir(flowsDir, { recursive: true })
    await writeFile(path, 'broken')
    const refused = await saveFlow(id)
    expect([refused.status, await readFile(path, 'utf8')]).toEqual([500, 'broken'])
    await rm(path)
    expect(await (await saveFlow(id)).json()).toEqual({ id })
    expect(((await (await saveFlow('missing')).json()) as { id: string }).id).not.toBe('missing')
  })

  it('別の画面で削除された下書きを、古い版から復活させない', async () => {
    const { id, savedAt } = await saved(await saveDraft(null))
    await removeDraft(id, savedAt)
    expect((await saveDraft(id, content, savedAt)).status).toBe(409)
    expect((await list()).drafts).toEqual([])
  })

  it('壊れた下書きだけを問題として知らせ、ほかのフローと下書きを返す', async () => {
    const { id } = await saved(await saveDraft(null))
    await writeFile(join(dataDir, 'drafts/broken.json'), '{')
    await writeFile(join(dataDir, 'drafts/empty.json'), 'null')
    await symlink(join(dataDir, 'missing'), join(dataDir, 'drafts/gone.json'))
    const { flows, drafts, problems } = await list()
    expect([flows.length, drafts.map((draft) => draft.id)]).toEqual([1, [id]])
    expect(problems.map(({ file }) => file)).toEqual(['drafts/broken.json', 'drafts/empty.json'])
  })

  it('元のフローを変えず、フローを削除すると一緒に消える', async () => {
    const before = (await list()).flows
    await saveDraft('demo-mypage')
    expect((await list()).flows).toEqual(before)
    await request('/api/flows/demo-mypage', { method: 'DELETE', headers: { Origin: base } })
    expect(await list()).toMatchObject({ flows: [], drafts: [] })
  })

  it.each<[string, unknown, unknown]>([
    ['フォルダーの外を指す id', '../x', content],
    ['URL のない内容', null, { ...content, url: ' ' }],
    ['知らない手順', null, { ...content, steps: [{ kind: 'goto' }] }],
    ['場所のない値', null, { ...content, fields: [{ name: '価格' }] }],
    ['空の内容', null, null],
  ])('%sを断る', async (_, id, body) => {
    expect((await saveDraft(id, body)).status).toBe(400)
    expect((await list()).drafts).toEqual([])
  })
})

describe('書き出しと取り込み', () => {
  const send = (path: string, source: string) =>
    request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source }),
    })
  const importFlow = async (source: string) => {
    const response = await send('/api/imports', source)
    expect(response.status).toBe(201)
    return ((await response.json()) as { id: string }).id
  }
  const flowOf = async (id: string) => (await list()).flows.find((flow) => flow.id === id)!
  const pageFlow = (): PageFlow => ({
    url: `${site.origin}/prices`,
    name: '店頭価格: 1/2',
    description: '',
    actions: [
      { kind: 'fill', target: { by: 'role', role: 'textbox', name: '品名' }, credential: '品名' },
    ],
    fields: [
      {
        name: 'トマト',
        css: 'css:light=html > body > table > tbody > tr:nth-of-type(1) > td:nth-of-type(2)',
      },
    ],
    screenshots: false,
  })

  it('書き出したファイルを取り込むと、今あるフローを残し、新しい ID で同じ内容を編集できる', async () => {
    const saved = await request('/api/flows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pageFlow()),
    })
    const { id } = (await saved.json()) as { id: string }
    const exported = await request(`/api/flows/${id}/export`)
    expect(exported.headers.get('Content-Disposition')).toContain(
      `filename*=UTF-8''${encodeURIComponent('店頭価格_ 1_2.json')}`,
    )
    const source = await exported.text()
    const preview = await send('/api/imports/check', source)
    expect(await preview.json()).toEqual({
      name: '店頭価格: 1/2',
      description: '',
      origin: site.origin,
      steps: ['/prices を開く', '「品名」にシークレット「品名」を入力する', '「トマト」を取得する'],
      retriesAfter: null,
      credentials: ['品名'],
    })
    const target = { by: 'css', css: 'button' }
    const retrying = { kind: 'click', target, endsLogin: true, retriesLogin: true }
    const flow = { ...JSON.parse(source), actions: [{ kind: 'click', target }, retrying] }
    const warned = await send('/api/imports/check', JSON.stringify(flow))
    expect(await warned.json()).toMatchObject({ retriesAfter: 3 })
    expect((await list()).flows).toHaveLength(2)
    const imported = await importFlow(source)
    expect(imported).not.toBe(id)
    expect((await flowOf(imported)).definition).toEqual(pageFlow())
    expect((await flowOf(imported)).missingCredentials).toEqual(['品名'])
  })

  it.each([
    ['JSON でないもの', () => 'id: prices', 'JSON を読めません'],
    ['フローでないもの', () => '{"name":"価格"}', '正しくありません'],
    [
      'http でない URL のフロー',
      () => JSON.stringify({ ...pageFlow(), url: 'file:///etc/passwd' }),
      'http://',
    ],
    ['大きすぎるもの', () => JSON.stringify('a'.repeat(100_000)), '大きすぎます'],
  ])('%sは、確かめる段階でも追加でも断る', async (_, source, message) => {
    for (const path of ['/api/imports/check', '/api/imports']) {
      const response = await send(path, source())
      expect(response.status).toBe(400)
      expect(JSON.stringify(await response.json())).toContain(message)
    }
    expect(await readdir(flowsDir)).toEqual(['demo-mypage.json'])
  })
})

describe('実行', () => {
  it('取得した値を保存し、作り直したアプリからも読める', async () => {
    await runToEnd('demo-mypage')
    app = openApp()
    expect((await list()).flows[0]?.lastSuccess?.values).toEqual({
      会員ランク: 'ゴールド',
      ポイント: '12,480 pt',
    })
  })

  it('失敗しても前回取得した値を残し、画面の画像を返す', async () => {
    await runToEnd('demo-mypage')
    const failing = await demoFlow('demo-mypage', site.origin)
    await writeFlow('demo-mypage', { ...failing, fields: [{ name: 'ポイント', css: '.missing' }] })
    const flow = await runToEnd('demo-mypage')
    expect(flow.lastRun).toMatchObject({ status: 'failed', step: 4, hasScreenshot: true })
    expect(flow.lastSuccess?.values).toMatchObject({ ポイント: '12,480 pt' })
    const image = await request('/api/flows/demo-mypage/screenshot')
    expect(image.headers.get('Content-Type')).toBe('image/png')
  })

  it('シークレットを保存せず、ファイルは本人だけが読める', async () => {
    await runToEnd('demo-mypage')
    const files = await readdir(dataDir, { recursive: true, withFileTypes: true })
    for (const file of files.filter((entry) => entry.isFile())) {
      const path = join(file.parentPath, file.name)
      const text = await readFile(path, 'utf8')
      for (const secret of Object.values(demoCredentials['demo-mypage']))
        expect(text).not.toContain(secret)
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    }
  })

  it('手順ごとの画面を最新の 1 回分だけ残し、フローを削除すると消す', async () => {
    const { lastRun } = await runToEnd('demo-mypage')
    expect(lastRun?.log?.every(({ shot }) => shot?.width === 1280)).toBe(true)
    const image = await request('/api/flows/demo-mypage/shots/4')
    expect(image.headers.get('Content-Type')).toBe('image/jpeg')
    expect((await request('/api/flows/demo-mypage/shots/5')).status).toBe(404)
    const flow = await demoFlow('demo-mypage', site.origin)
    await writeFlow('demo-mypage', { ...flow, screenshots: false })
    const { lastRun: latest } = await runToEnd('demo-mypage')
    expect(latest?.log?.some(({ shot }) => shot)).toBe(false)
    expect((await request('/api/flows/demo-mypage/shots/4')).status).toBe(404)
    await writeFlow('demo-mypage', flow)
    await runToEnd('demo-mypage')
    await request('/api/flows/demo-mypage', { method: 'DELETE', headers: { Origin: base } })
    expect(await readdir(join(dataDir, 'shots'))).toEqual([])
  })

  it('実行中の追加の要求を断る', async () => {
    const finish = await startRun('demo-mypage')
    expect((await requestRun('demo-mypage')).status).toBe(409)
    await finish()
  })

  it('中止すると、前回の値と途中までのログを残し、すぐに次を実行できる', async () => {
    await runToEnd('demo-mypage')
    const waiting = Promise.withResolvers<void>()
    const slow = serve(async () => {
      waiting.resolve()
      await Bun.sleep(5000)
      return new Response('')
    })
    try {
      const flow = await demoFlow('demo-mypage', site.origin)
      const actions = [{ kind: 'goto' as const, url: slow.origin }, ...flow.actions]
      await writeFlow('demo-mypage', { ...flow, actions })
      const finish = await startRun('demo-mypage')
      await waiting.promise
      const events = (await request('/api/events')).body!.getReader()
      const [, data] = /^data: (.+)$/m.exec(new TextDecoder().decode((await events.read()).value))!
      const { id } = JSON.parse(data!) as Run
      await events.cancel()
      const stop = () => request(`/api/runs/${id}`, { method: 'DELETE', headers: { Origin: base } })
      expect((await stop()).status).toBe(202)
      const { lastRun, lastSuccess } = await finish()
      expect(lastRun).toMatchObject({ id, status: 'stopped', step: 1, error: null })
      expect(lastRun?.log).toHaveLength(2)
      expect(lastSuccess?.values).toMatchObject({ ポイント: '12,480 pt' })
      expect((await stop()).status).toBe(404)
      await writeFlow('demo-mypage', flow)
      expect((await runToEnd('demo-mypage')).lastRun?.status).toBe('succeeded')
    } finally {
      await slow.stop()
    }
  })

  it('知らないフローには 404 を返す', async () => {
    expect((await requestRun('unknown')).status).toBe(404)
  })
})

describe('実行ログ', () => {
  it('開いたページと、値を取り出した要素の HTML を手順ごとに残す', async () => {
    const log = (await runToEnd('demo-mypage')).lastRun!.log!
    expect(log).toHaveLength(5)
    expect(log[0]?.details).toEqual([`200 ${site.origin}/login「ダミー会員サイト」`])
    expect(log[4]?.details).toEqual([
      '「会員ランク」を探す場所: .rank',
      { key: '会員ランク', source: '<span class="rank">ゴールド</span>' },
      '「ポイント」を探す場所: .point-value',
      { key: 'ポイント', source: '<span class="point-value">12,480 pt</span>' },
    ])
    for (const { ms } of log) expect(ms).toBeGreaterThanOrEqual(0)
  })

  it('シークレットを含む要素は、HTML ごと伏せる', async () => {
    const flow = await demoFlow('demo-mypage', site.origin)
    await writeFlow('demo-mypage', { ...flow, fields: [{ name: 'ID', css: '.member-id' }] })
    const { lastRun } = await runToEnd('demo-mypage')
    expect(lastRun?.log?.[4]?.details[1]).toEqual({ key: 'ID', source: '***' })
  })

  it.each([
    ['エンコードした', '秘密/a@b', '%E7%A7%98%E5%AF%86%2Fa%40b'],
    ['% を含むまま書いた', 'abc%2Bdef%3D', 'abc%2Bdef%3D'],
  ])('%sシークレットが URL にあれば、手順と詳細の両方で伏せる', async (_, secret, path) => {
    const page = serve(
      () => new Response('<p>着いた</p>', { headers: { 'Content-Type': 'text/html' } }),
    )
    await writeFlow('url', flowWith(`${page.origin}/${path}`, { 値: 'p' }, [fillSecret('ID')]))
    await createCredentials(dataDir, createSecretKey(join(dataDir, 'keys'))).save('url', {
      origin: page.origin,
      name: 'ID',
      value: secret,
    })
    const { lastRun } = await runToEnd('url')
    await page.stop()
    expect(lastRun?.steps[0]).toBe('/*** を開く')
    expect(lastRun?.log?.[0]?.details).toEqual([`200 ${page.origin}/***「」`])
  })

  it('失敗したときも、どこを探していたかを残す', async () => {
    const flow = await demoFlow('demo-mypage', site.origin)
    await writeFlow('demo-mypage', { ...flow, fields: [{ name: '会員ランク', css: '.missing' }] })
    const { lastRun } = await runToEnd('demo-mypage')
    expect(lastRun?.status).toBe('failed')
    expect(lastRun?.log?.at(-1)?.details).toEqual(['「会員ランク」を探す場所: .missing'])
  })
})

describe('画面からの追加、編集、削除', () => {
  const send = (method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const prices = (extra = {}) => ({
    url: `${site.origin}/prices`,
    name: '店頭価格',
    actions: [] as PageAction[],
    fields: [{ name: 'トマト', css: 'tr:nth-of-type(1) > td.price' }],
    ...extra,
  })

  it('一覧を保存すると、配列で取得でき、同じ内容のまま画面で編集できる', async () => {
    const fields: PageFlow['fields'] = [
      {
        name: '価格',
        css: 'css:light=tbody > tr',
        list: { skip: 1, limit: 2, cells: [{ name: '', css: 'td.price' }], plain: true },
      },
      {
        name: '価格表',
        css: 'css:light=tbody > tr',
        list: {
          limit: null,
          cells: [
            { name: '名前', css: ':scope > td:nth-of-type(1)' },
            { name: '価格', css: 'td.price', required: true },
            { name: '全部', css: 'td', many: true },
          ],
        },
      },
    ]
    const saved = await send('POST', '/api/flows', prices({ fields }))
    const { id } = (await saved.json()) as { id: string }
    const flow = await runToEnd(id)
    expect(flow.lastSuccess?.values).toEqual({
      価格: ['198円', '88円'],
      価格表: [
        { 名前: 'トマト', 価格: '128円', 全部: ['トマト', '128円'] },
        { 名前: 'キャベツ', 価格: '198円', 全部: ['キャベツ', '198円'] },
        { 名前: 'にんじん', 価格: '88円', 全部: ['にんじん', '88円'] },
      ],
    })
    expect(flow.definition.fields).toEqual(fields)
  })

  it('実行テストは、保存も記録もせずに全件の値を返す', async () => {
    const fields: PageFlow['fields'] = [
      {
        name: '価格',
        css: 'tbody > tr',
        list: { limit: null, cells: [{ name: '', css: 'td.price' }], plain: true },
      },
    ]
    const response = await send('POST', '/api/test-runs', { flow: prices({ fields }) })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ values: { 価格: ['128円', '198円', '88円'] } })
    expect(await readdir(flowsDir)).toEqual(['demo-mypage.json'])
  })

  it('実行テストの失敗は、止まった手順と理由を返す', async () => {
    const fields = [{ name: '価格', css: '.missing' }]
    const response = await send('POST', '/api/test-runs', { flow: prices({ fields }) })
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({
      error: '手順 2 で失敗しました: 時間内に終わりませんでした',
    })
  })

  it('実行テストは、登録していないシークレットがあれば始めない', async () => {
    const target = { by: 'css', css: '#word' }
    const actions = [{ kind: 'fill', target, credential: 'パスワード' }] as PageAction[]
    const response = await send('POST', '/api/test-runs', { flow: prices({ actions }) })
    expect(response.status).toBe(409)
  })

  it('選んだ値をフローとして保存し、実行して、削除できる', async () => {
    const view = await readView(await send('POST', '/api/pages', { url: prices().url }))
    expect(view).toMatchObject({ title: 'ダミー会員サイト' })
    const saved = await send('POST', '/api/flows', prices())
    expect(saved.status).toBe(201)
    const { id } = (await saved.json()) as { id: string }
    expect((await runToEnd(id)).lastSuccess?.values).toEqual({ トマト: '128円' })
    expect((await send('DELETE', `/api/flows/${id}`)).status).toBe(200)
    expect(await readdir(flowsDir)).toEqual(['demo-mypage.json'])
    expect((await readdir(dataDir)).filter((name) => name.startsWith(id))).toEqual([])
  })

  it.each([
    ['値がない', { fields: [] }],
    [
      '一覧の項目に名前がない',
      {
        fields: [{ name: 'a', css: 'li', list: { limit: null, cells: [{ name: '', css: 'b' }] } }],
      },
    ],
    ['一覧の項目がない', { fields: [{ name: 'a', css: 'li', list: { limit: null, cells: [] } }] }],
    ['値の名前が重なっている', { fields: [1, 2].map(() => ({ name: 'a', css: 'p' })) }],
    ['フローの名前がない', { name: ' ' }],
    ['http でない URL', { url: 'file:///etc/passwd' }],
  ])('%sものは保存しない', async (_, extra) => {
    expect((await send('POST', '/api/flows', prices(extra))).status).toBe(400)
    expect(await readdir(flowsDir)).toEqual(['demo-mypage.json'])
  })

  it('写真で操作してから選んだ値を保存し、同じ操作で取得して、編集できる', async () => {
    const { url } = prices()
    const open = async (actions: PageAction[]) => {
      const response = await send('POST', '/api/pages', { url, actions })
      const view = await readView(response)
      return { ...view, ...view.shots.at(-1)! }
    }
    const target = (controls: PageControl[], name: string) => ({
      by: 'css' as const,
      css: controls.find((control) => control.name === name)!.css,
    })
    const first = await open([])
    const typed = await open([
      { kind: 'fill', target: target(first.controls, '品名'), text: 'キャベツ' },
    ])
    const { actions, texts } = await open([
      ...typed.actions,
      { kind: 'click', target: target(typed.controls, '絞り込む') },
    ])
    expect(texts.map(({ text }) => text)).not.toContain('128円')
    const { css } = texts.find(({ text }) => text === '198円')!
    const flow = prices({ actions, fields: [{ name: '価格', css }] })
    const { id } = (await (await send('POST', '/api/flows', flow)).json()) as { id: string }
    expect(actions).toEqual([
      {
        kind: 'fill',
        target: { by: 'role', role: 'textbox', name: '品名' },
        text: 'キャベツ',
      },
      { kind: 'click', target: { by: 'role', role: 'button', name: '絞り込む' } },
    ])
    expect(await runToEnd(id)).toMatchObject({
      lastSuccess: { values: { 価格: '198円' } },
      definition: { actions, fields: flow.fields },
    })
  })

  it.each([
    [
      'シークレットの入力',
      { kind: 'fill', target: { by: 'label', label: 'ID', secret: 'DEMO_ID' } },
    ],
    ['知らない操作', { kind: 'goto', target: { by: 'css', css: 'a' } }],
    ['場所のない操作', { kind: 'click' }],
    ['文字のない入力', { kind: 'fill', target: { by: 'css', css: 'input' }, text: ' ' }],
    ['形の違うもの', null],
  ])('%sは、開くときも保存するときも断る', async (_, action) => {
    const body = { ...prices(), actions: [action] }
    expect((await send('POST', '/api/pages', body)).status).toBe(400)
    expect((await send('POST', '/api/flows', body)).status).toBe(400)
    expect(await readdir(flowsDir)).toEqual(['demo-mypage.json'])
  })

  it('http でない URL は開かない', async () => {
    expect((await send('POST', '/api/pages', { url: 'file:///etc/passwd' })).status).toBe(400)
  })

  it('開けないページは理由を返す', async () => {
    const response = await send('POST', '/api/pages', { url: `${site.origin}/unknown` })
    await expect(readView(response)).rejects.toThrow(
      'ページを開けませんでした: ページが 404 を返しました',
    )
  })

  it.each([
    ['1 行の値', 'input', 'demo-user'],
    ['改行で終わる値', 'textarea', 'demo-user\n'],
    ['途中に改行のある値', 'textarea', 'demo-user\nsecond'],
  ])('ページを開けなかった理由に出たシークレットを伏せて返す: %s', async (_, tag, value) => {
    const page = servePage(`<label>ID <${tag} oninput="const { value } = this
      document.createTreeWalker = () => { throw new Error('見本 ' + value) }"></${tag}></label>`)
    await createCredentials(dataDir, createSecretKey(join(dataDir, 'keys'))).save('demo-mypage', {
      origin: page.origin,
      name: 'ID',
      value,
    })
    const response = await send('POST', '/api/pages', {
      id: 'demo-mypage',
      url: page.origin,
      actions: [fillSecret('ID')],
    })
    const body = await response.text()
    await page.stop()
    expect(body).toContain('ページを開けませんでした')
    expect(body).toContain('見本 ***')
    expect(body).not.toContain('demo-user')
  })

  it('写真は、全部の操作が終わる前に 1 枚ずつ届く', async () => {
    const actions = [{ kind: 'click', target: { by: 'text', text: 'ない' } }]
    const response = await send('POST', '/api/pages', { url: prices().url, actions })
    const arrived: { kind: string; at: number }[] = []
    for await (const event of readPageEvents(response))
      arrived.push({ kind: Object.keys(event)[0]!, at: performance.now() })
    expect(arrived.map(({ kind }) => kind)).toEqual(['shot', 'view'])
    expect(arrived[1]!.at - arrived[0]!.at).toBeGreaterThan(500)
  })

  it('途中で接続を切ると、操作を続けずにブラウザーを閉じる', async () => {
    const closed = Promise.withResolvers<number>()
    const watched = serve((request) => {
      if (new URL(request.url).pathname !== '/wait')
        return new Response('<p>a</p><script>new EventSource("/wait")</script>', {
          headers: { 'Content-Type': 'text/html' },
        })
      request.signal.addEventListener('abort', () => closed.resolve(performance.now()))
      return new Response(new ReadableStream(), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    const server = serve(app.fetch)
    const stopping = new AbortController()
    try {
      const response = await fetch(`${server.origin}/api/pages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: server.origin, Cookie: cookie },
        body: JSON.stringify({
          url: watched.origin,
          actions: [{ kind: 'click', target: { by: 'text', text: 'ない' } }],
        }),
        signal: stopping.signal,
      })
      await readPageEvents(response).next()
      const stoppedAt = performance.now()
      stopping.abort()
      expect((await closed.promise) - stoppedAt).toBeLessThan(1000)
    } finally {
      await Promise.all([server.stop(), watched.stop()])
    }
  })

  it('操作で止まったときは、その直前の写真と、止まった理由を返す', async () => {
    const actions = [{ kind: 'click', target: { by: 'text', text: 'ない' } }]
    const response = await send('POST', '/api/pages', { url: prices().url, actions })
    expect(response.status).toBe(200)
    expect(await readView(response)).toMatchObject({
      shots: [{ width: 1280 }],
      actions: [],
      stopped: '「ない」を押す操作で止まりました（時間内に終わりませんでした）',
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

  describe('編集', () => {
    const original = (): PageFlow => ({
      url: `${site.origin}/prices`,
      name: '店頭価格',
      description: '',
      actions: [],
      fields: [
        { name: 'トマト', css: 'css:light=tr:nth-of-type(1) > td:nth-of-type(2)' },
        { name: 'キャベツ', css: 'tr:nth-of-type(2) > td.price' },
      ],
      screenshots: true,
    })
    const stored = async () => JSON.parse(await readFile(pathOf('prices'), 'utf8'))
    const shown = async () => (await list()).flows.find(({ id }) => id === 'prices')
    const update = async (after: unknown, before?: unknown) =>
      send('PUT', '/api/flows/prices', { before: before ?? (await shown())?.definition, after })

    beforeEach(() => writeFlow('prices', original()))

    it('名前と説明だけを変えたときは、前回の結果を残す', async () => {
      const before = await runToEnd('prices')
      const after = {
        ...original(),
        name: '新しい名前',
        description: '店頭価格を取る。\n朝に更新: 9:00',
      }
      expect((await update(after)).status).toBe(200)
      expect(await shown()).toMatchObject({ definition: after, lastSuccess: before.lastSuccess })
      expect(await stored()).toEqual(after)
      expect((await readdir(flowsDir)).toSorted()).toEqual(['demo-mypage.json', 'prices.json'])
    })

    it('画面を残さないように変えると、残っていた画面だけを消す', async () => {
      const before = await runToEnd('prices')
      expect((await request('/api/flows/prices/shots/1')).status).toBe(200)
      expect((await update({ ...original(), screenshots: false })).status).toBe(200)
      expect((await request('/api/flows/prices/shots/1')).status).toBe(404)
      const after = await shown()
      expect(after?.lastSuccess).toEqual(before.lastSuccess)
      expect(after?.lastRun?.log?.some(({ shot }) => shot)).toBe(false)
      expect(after?.definition.screenshots).toBe(false)
    })

    it('取得する値を変えると、前回の結果を消し、次の実行で新しい値を取る', async () => {
      await runToEnd('prices')
      const fields = [{ name: 'にんじん', css: 'tr:nth-of-type(3) > td.price' }]
      expect((await update({ ...original(), fields })).status).toBe(200)
      expect(await shown()).toMatchObject({
        lastRun: null,
        lastSuccess: null,
        definition: { fields },
      })
      expect((await runToEnd('prices')).lastSuccess?.values).toEqual({ にんじん: '88円' })
    })

    it('操作を変えると、前回の結果を消す', async () => {
      await writeFlow('prices', { ...original(), actions: [click('絞り込む')] })
      const { definition } = await runToEnd('prices')
      expect(definition.actions).toHaveLength(1)
      expect((await update(original())).status).toBe(200)
      expect(await stored()).toEqual(original())
      expect(await shown()).toMatchObject({ lastRun: null, lastSuccess: null })
    })

    it('URL の表記だけを変えたときは、前回の結果を残す', async () => {
      const before = await runToEnd('prices')
      const url = `${site.origin.toUpperCase()}/x/../prices?`
      expect((await update({ ...original(), url })).status).toBe(200)
      expect((await shown())?.lastSuccess).toEqual(before.lastSuccess)
      expect(await stored()).toEqual(original())
    })

    it('編集を始めたあとにファイルが変わっていたら、上書きせず、前回の結果も残す', async () => {
      const { lastSuccess } = await runToEnd('prices')
      const changed = { ...original(), fields: [{ name: 'にんじん', css: 'td' }] }
      await writeFlow('prices', changed)
      expect((await update({ ...original(), name: '新しい名前' }, original())).status).toBe(409)
      expect(await stored()).toEqual(changed)
      expect((await shown())?.lastSuccess).toEqual(lastSuccess)
    })

    it('数字だけの名前の値も、選んだ順番のまま残す', async () => {
      const fields = ['2025', '2024'].map((name) => ({ name, css: 'p' }))
      expect((await update({ ...original(), fields })).status).toBe(200)
      expect((await shown())?.definition.fields).toEqual(fields)
    })

    it('正しくない内容と、知らないフローを断る', async () => {
      expect((await update(prices({ fields: [] }))).status).toBe(400)
      expect((await update(prices({ url: 'file:///etc/passwd' }))).status).toBe(400)
      expect(
        (await send('PUT', '/api/flows/unknown', { before: prices(), after: prices() })).status,
      ).toBe(404)
      expect(await stored()).toEqual(original())
    })

    it('実行中のフローは変更しない', async () => {
      const finish = await startRun('prices')
      expect((await update({ ...original(), name: '別の名前' })).status).toBe(409)
      await finish()
      expect(await stored()).toEqual(original())
    })
  })

  it('実行中のフローは削除しない', async () => {
    const finish = await startRun('demo-mypage')
    expect((await send('DELETE', '/api/flows/demo-mypage')).status).toBe(409)
    await finish()
    expect(await readdir(flowsDir)).toEqual(['demo-mypage.json'])
  })
})

describe('進捗の配信', () => {
  it('ステップの進みと完了を順に送る', async () => {
    const response = await request('/api/events')
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    await requestRun('demo-mypage')
    let received = ''
    while (!/"step":4.*data: null/s.test(received)) received += (await reader.read()).value
    await reader.cancel()
    expect(received).toStartWith('data: null')
    const steps = [...received.matchAll(/"step":(\d+),"status":"running"/g)].map((m) => m[1])
    expect(steps).toEqual(['0', '1', '2', '3', '4'])
  })
})

describe('外部サイトからの要求', () => {
  it('別のサイトから送られた実行の要求を断る', async () => {
    const response = await requestRun('demo-mypage', 'https://evil.example')
    expect(response.status).toBe(403)
  })

  it('手元だけで待ち受けるときは、別のホスト名での要求を断る', async () => {
    expect((await app.request('http://evil.example/')).status).toBe(403)
    app = openApp('0.0.0.0')
    expect((await app.request('http://browser-flow.example/')).status).toBe(200)
  })
})
