import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createApp } from '../src/server/app'
import type { FlowList, PageAction, PageControl, PageFlow, PageView } from '../src/shared/types'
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
  return createApp({
    hostname,
    flowsDir,
    dataDir,
    keysDir: join(dataDir, 'keys'),
    secrets,
    stepTimeoutMs: 1500,
  })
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
  const flowSource = async (id: string) =>
    (await demoFlowSource('mypage', site.origin)).replace('demo-mypage', id)

  beforeEach(async () => {
    for (const id of ['a', 'b']) await writeFile(join(flowsDir, `${id}.yaml`), await flowSource(id))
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
      const source = (await flowSource('c')).replace(/ {2}- fill:.*\n/g, '')
      const imported = await send('POST', '/api/imports', { source })
      for (const response of [saved, imported])
        added.push(((await response.json()) as { id: string }).id)
    }
    expect(await shownIds()).toEqual(['a', 'b', 'demo-mypage', ...added])
  })

  it('消えたフローや知らないフローがあっても、残りの順番を保つ', async () => {
    await send('PUT', '/api/flow-order', { ids: ['b', 'missing', 'a'] })
    await rm(join(flowsDir, 'b.yaml'))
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

  it('フローとして保存しても ID を変えず、同じ ID の YAML があれば上書きしない', async () => {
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
    const path = join(flowsDir, `${id}.yaml`)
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
  const pageFlow = () => ({
    url: `${site.origin}/prices`,
    name: '店頭価格: 1/2',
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

  it('書き出した YAML を取り込むと、今あるフローを残し、新しい ID で同じ内容を編集できる', async () => {
    const saved = await request('/api/flows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pageFlow()),
    })
    const { id } = (await saved.json()) as { id: string }
    const exported = await request(`/api/flows/${id}/export`)
    expect(exported.headers.get('Content-Disposition')).toContain(
      `filename*=UTF-8''${encodeURIComponent('店頭価格_ 1_2.yaml')}`,
    )
    const source = await exported.text()
    const preview = await send('/api/imports/check', source)
    expect(await preview.json()).toEqual({
      name: '店頭価格: 1/2',
      description: '',
      origin: site.origin,
      steps: ['/prices を開く', '「品名」にシークレット「品名」を入力する', '「トマト」を取得する'],
      credentials: ['品名'],
    })
    expect((await list()).flows).toHaveLength(2)
    const imported = await importFlow(source)
    expect(imported).not.toBe(id)
    expect((await flowOf(imported)).editable).toEqual((await flowOf(id)).editable)
    expect((await flowOf(imported)).missingCredentials).toEqual(['品名'])
  })

  it.each(['95092455', '1e234567', 'abcdef01'])(
    '元の ID が %s でも、取り込んだフローを画面から編集できる',
    async (original) => {
      const saved = await request('/api/flows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pageFlow()),
      })
      const { id } = (await saved.json()) as { id: string }
      const source = await readFile(join(flowsDir, `${id}.yaml`), 'utf8')
      const quoted = /^\d/.test(original) ? `"${original}"` : original
      const renamed = source.replace(/^id: .*$/m, `id: ${quoted}`)
      const imported = await Promise.all(Array.from({ length: 20 }, () => importFlow(renamed)))
      const { flows } = await list()
      const editable = flows.filter((flow) => flow.editable).map((flow) => flow.id)
      expect(imported.filter((item) => !editable.includes(item))).toEqual([])
    },
  )

  it('ID をほかの場所で使い回す YAML は、確かめた内容と変わるため断る', async () => {
    const source = `id: &a foo
name: *a
baseUrl: ${site.origin}
steps:
  - goto: /prices
  - fill: { label: 品名, value: *a }
`
    for (const path of ['/api/imports/check', '/api/imports']) {
      const response = await send(path, source)
      expect(response.status).toBe(400)
      expect(JSON.stringify(await response.json())).toContain('アンカー')
    }
  })

  it('手書きのコメントを残し、取り込んだフローを実行できる', async () => {
    const source = `# 店頭の値段
id: prices
name: 価格
baseUrl: ${site.origin}
steps:
  - goto: /prices # 毎朝変わる
  - extract: { トマト: { css: 'tr:first-child > .price', type: number } }
`
    const id = await importFlow(source)
    const saved = await readFile(join(flowsDir, `${id}.yaml`), 'utf8')
    expect(saved).toContain('# 店頭の値段')
    expect(saved).toContain('# 毎朝変わる')
    expect((await runToEnd(id)).lastSuccess?.values).toEqual({ トマト: 128 })
  })

  it.each([
    ['環境変数を使うフロー', () => demoFlowSource('mypage', site.origin), '環境変数'],
    ['YAML でないもの', async () => 'a: [', 'YAML'],
    ['大きすぎるもの', async () => `# ${'a'.repeat(100_000)}`, '大きすぎます'],
  ])('%sは、確かめる段階でも追加でも断る', async (_, source, message) => {
    for (const path of ['/api/imports/check', '/api/imports']) {
      const response = await send(path, await source())
      expect(response.status).toBe(400)
      expect(JSON.stringify(await response.json())).toContain(message)
    }
    expect(await readdir(flowsDir)).toEqual(['mypage.yaml'])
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
    const files = await readdir(dataDir, { recursive: true, withFileTypes: true })
    for (const file of files.filter((entry) => entry.isFile())) {
      const path = join(file.parentPath, file.name)
      const text = await readFile(path, 'utf8')
      for (const secret of Object.values(demoSecrets)) expect(text).not.toContain(secret)
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    }
  })

  it('手順ごとの画面を最新の 1 回分だけ残し、フローを削除すると消す', async () => {
    const { lastRun } = await runToEnd('demo-mypage')
    expect(lastRun?.log?.every(({ shot }) => shot?.width === 1280)).toBe(true)
    const image = await request('/api/flows/demo-mypage/shots/5')
    expect(image.headers.get('Content-Type')).toBe('image/jpeg')
    expect((await request('/api/flows/demo-mypage/shots/6')).status).toBe(404)
    const path = join(flowsDir, 'mypage.yaml')
    const source = await readFile(path, 'utf8')
    await writeFile(path, source.replace('steps:', 'screenshots: false\nsteps:'))
    const { lastRun: latest } = await runToEnd('demo-mypage')
    expect(latest?.log?.some(({ shot }) => shot)).toBe(false)
    expect((await request('/api/flows/demo-mypage/shots/5')).status).toBe(404)
    await writeFile(path, source)
    await runToEnd('demo-mypage')
    await request('/api/flows/demo-mypage', { method: 'DELETE', headers: { Origin: base } })
    expect(await readdir(join(dataDir, 'shots'))).toEqual([])
  })

  it('実行中の追加の要求を断る', async () => {
    const finish = await startRun('demo-mypage')
    expect((await requestRun('demo-mypage')).status).toBe(409)
    await finish()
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

  it('シークレットを含む要素は、HTML ごと伏せる', async () => {
    const source = await demoFlowSource('mypage', site.origin)
    await writeFile(join(flowsDir, 'mypage.yaml'), source.replace('.rank', '.member-id'))
    const { lastRun } = await runToEnd('demo-mypage')
    expect(lastRun?.log?.[5]?.details[1]).toBe('***')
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
        list: { limit: 2, cells: [{ name: '', css: 'td.price' }], plain: true },
      },
      {
        name: '価格表',
        css: 'css:light=tbody > tr',
        list: {
          limit: null,
          cells: [
            { name: '名前', css: ':scope > td:nth-of-type(1)' },
            { name: '価格', css: 'td.price' },
            { name: '全部', css: 'td', many: true },
          ],
        },
      },
    ]
    const saved = await send('POST', '/api/flows', prices({ fields }))
    const { id } = (await saved.json()) as { id: string }
    const flow = await runToEnd(id)
    expect(flow.lastSuccess?.values).toEqual({
      価格: ['128円', '198円'],
      価格表: [
        { 名前: 'トマト', 価格: '128円', 全部: ['トマト', '128円'] },
        { 名前: 'キャベツ', 価格: '198円', 全部: ['キャベツ', '198円'] },
        { 名前: 'にんじん', 価格: '88円', 全部: ['にんじん', '88円'] },
      ],
    })
    expect(flow.editable?.fields).toEqual(fields)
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
    expect(await readdir(flowsDir)).toEqual(['mypage.yaml'])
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
    expect(await readdir(flowsDir)).toEqual(['mypage.yaml'])
  })

  it('写真で操作してから選んだ値を保存し、同じ操作で取得して、編集できる', async () => {
    const { url } = prices()
    const open = async (actions: PageAction[]) => {
      const response = await send('POST', '/api/pages', { url, actions })
      const view = (await response.json()) as PageView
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
    expect(await readFile(join(flowsDir, `${id}.yaml`), 'utf8')).toContain(`steps:
  - goto: /prices
  - fill:
      role: textbox
      name: 品名
      value: キャベツ
  - click:
      role: button
      name: 絞り込む
  - extract:`)
    expect(await runToEnd(id)).toMatchObject({
      lastSuccess: { values: { 価格: '198円' } },
      editable: { actions, fields: flow.fields },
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

  it('操作で止まったときは、その直前の写真と、止まった理由を返す', async () => {
    const actions = [{ kind: 'click', target: { by: 'text', text: 'ない' } }]
    const response = await send('POST', '/api/pages', { url: prices().url, actions })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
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
    const file = 'prices.yaml'
    const source = () => `id: prices
name: 店頭価格
baseUrl: ${site.origin}
steps:
  - goto: /prices
  - extract:
      トマト:
        css: css:light=html > body > table > tbody > tr:nth-of-type(1) >
          td:nth-of-type(2)
      キャベツ:
        css: tr:nth-of-type(2) > td.price
`
    const editable = async () => (await list()).flows.find(({ id }) => id === 'prices')?.editable
    const update = async (after: unknown, before?: unknown) =>
      send('PUT', '/api/flows/prices', { before: before ?? (await editable()), after })

    it('名前だけを変えたときは、前回の結果を残す', async () => {
      await writeFile(join(flowsDir, file), source())
      const before = await runToEnd('prices')
      expect((await update({ ...before.editable, name: '新しい名前' })).status).toBe(200)
      const after = (await list()).flows.find(({ id }) => id === 'prices')
      expect(after).toMatchObject({ name: '新しい名前', lastSuccess: before.lastSuccess })
      expect(await readFile(join(flowsDir, file), 'utf8')).toBe(
        source().replace('店頭価格', '新しい名前'),
      )
      expect((await readdir(flowsDir)).sort()).toEqual(['mypage.yaml', file])
    })

    it('説明を書いて保存しても、前回の結果を残し、もう一度編集できる', async () => {
      await writeFile(join(flowsDir, file), source())
      const before = await runToEnd('prices')
      const description = '店頭価格を取る。\n朝に更新: 9:00'
      expect((await update({ ...before.editable, description })).status).toBe(200)
      const after = (await list()).flows.find(({ id }) => id === 'prices')
      expect(after).toMatchObject({ description, lastSuccess: before.lastSuccess })
      expect((await update({ ...after?.editable, description: '' })).status).toBe(200)
      expect(await readFile(join(flowsDir, file), 'utf8')).toBe(source())
    })

    it('画面を残さないように変えると、残っていた画面だけを消す', async () => {
      await writeFile(join(flowsDir, file), source())
      const before = await runToEnd('prices')
      expect((await request('/api/flows/prices/shots/1')).status).toBe(200)
      expect((await update({ ...before.editable, screenshots: false })).status).toBe(200)
      expect((await request('/api/flows/prices/shots/1')).status).toBe(404)
      const after = (await list()).flows.find(({ id }) => id === 'prices')
      expect(after?.lastSuccess).toEqual(before.lastSuccess)
      expect(after?.lastRun?.log?.some(({ shot }) => shot)).toBe(false)
      expect(after?.editable?.screenshots).toBe(false)
      expect((await update({ ...after?.editable, screenshots: true })).status).toBe(200)
      expect(await readFile(join(flowsDir, file), 'utf8')).toBe(source())
    })

    it('取得する値を変えると、前回の結果を消し、次の実行で新しい値を取る', async () => {
      await writeFile(join(flowsDir, file), source())
      const { editable: before } = await runToEnd('prices')
      const fields = [{ name: 'にんじん', css: 'tr:nth-of-type(3) > td.price' }]
      expect((await update({ ...before, fields })).status).toBe(200)
      const after = (await list()).flows.find(({ id }) => id === 'prices')
      expect(after).toMatchObject({ lastRun: null, lastSuccess: null, editable: { fields } })
      expect((await runToEnd('prices')).lastSuccess?.values).toEqual({ にんじん: '88円' })
    })

    it('操作を変えると、前回の結果を消す', async () => {
      const click = '  - click:\n      role: button\n      name: 絞り込む\n  - extract:'
      await writeFile(join(flowsDir, file), source().replace('  - extract:', click))
      const { editable: before } = await runToEnd('prices')
      expect(before?.actions).toHaveLength(1)
      expect((await update({ ...before, actions: [] })).status).toBe(200)
      expect(await readFile(join(flowsDir, file), 'utf8')).toBe(source())
      const after = (await list()).flows.find(({ id }) => id === 'prices')
      expect(after).toMatchObject({ lastRun: null, lastSuccess: null })
    })

    it('URL の表記だけを変えたときは、前回の結果を残す', async () => {
      await writeFile(join(flowsDir, file), source())
      const before = await runToEnd('prices')
      const url = `${site.origin.toUpperCase()}/x/../prices?`
      expect((await update({ ...before.editable, url })).status).toBe(200)
      const after = (await list()).flows.find(({ id }) => id === 'prices')
      expect(after?.lastSuccess).toEqual(before.lastSuccess)
      expect(await readFile(join(flowsDir, file), 'utf8')).toBe(source())
    })

    it('画面から保存できないパスのフローも、問題のある定義にしない', async () => {
      const yaml = source().replace('goto: /prices', 'goto: /a/..//prices')
      await writeFile(join(flowsDir, file), yaml)
      expect((await list()).problems).toEqual([])
      expect(await editable()).toBeNull()
    })

    it('編集を始めたあとにファイルが変わっていたら、上書きせず、前回の結果も残す', async () => {
      await writeFile(join(flowsDir, file), source())
      const { editable: before, lastSuccess } = await runToEnd('prices')
      const byHand = source().replace(
        'tr:nth-of-type(2) > td.price',
        'tr:nth-of-type(3) > td.price',
      )
      await writeFile(join(flowsDir, file), byHand)
      expect((await update({ ...before, name: '新しい名前' }, before)).status).toBe(409)
      expect(await readFile(join(flowsDir, file), 'utf8')).toBe(byHand)
      const after = (await list()).flows.find(({ id }) => id === 'prices')
      expect(after?.lastSuccess).toEqual(lastSuccess)
    })

    it('追加したフローは、数字だけの名前の値があっても編集できる', async () => {
      const fields = ['2025', '2024'].map((name) => ({ name, css: 'p' }))
      const { id } = (await (await send('POST', '/api/flows', prices({ fields }))).json()) as {
        id: string
      }
      const flow = (await list()).flows.find((item) => item.id === id)
      expect(flow?.editable?.fields).toHaveLength(2)
    })

    it.each([
      ['コメント', (yaml: string) => `# メモ\n${yaml}`],
      ['説明の引用符', (yaml: string) => yaml.replace('baseUrl', 'description: "説明"\nbaseUrl')],
      ['数値の指定', (yaml: string) => `${yaml}        type: number\n`],
      ['css 以外の指定', (yaml: string) => yaml.replace(/css: tr.*/, 'text: 198円')],
      ['css 以外だけの指定', (yaml: string) => yaml.replace(/css: .*/g, 'text: 198円')],
      ['フロー名の空白', (yaml: string) => yaml.replace('店頭価格', '" 店頭価格"')],
      ['値の名前の空白', (yaml: string) => yaml.replace('キャベツ', '"キャベツ "')],
      ['取得のあとの手順', (yaml: string) => `${yaml}  - click:\n      text: 絞り込む\n`],
      [
        'シークレットの入力',
        (yaml: string) =>
          yaml.replace(
            '  - extract:',
            '  - fill:\n      label: ID\n      secret: DEMO_ID\n  - extract:',
          ),
      ],
    ])('保存すると%sが失われるフローは、変更しない', async (_, edit) => {
      await writeFile(join(flowsDir, file), source())
      const body = await editable()
      expect(body).toBeTruthy()
      await writeFile(join(flowsDir, file), edit(source()))
      expect((await list()).problems).toEqual([])
      expect(await editable()).toBeNull()
      expect((await update(body, body)).status).toBe(409)
      expect(await readFile(join(flowsDir, file), 'utf8')).toBe(edit(source()))
    })

    it('正しくない内容と、知らないフローを断る', async () => {
      await writeFile(join(flowsDir, file), source())
      expect((await update(prices({ fields: [] }))).status).toBe(400)
      expect(
        (await send('PUT', '/api/flows/unknown', { before: prices(), after: prices() })).status,
      ).toBe(404)
      expect(await readFile(join(flowsDir, file), 'utf8')).toBe(source())
    })

    it('実行中のフローは変更しない', async () => {
      await writeFile(join(flowsDir, file), source())
      const body = await editable()
      const finish = await startRun('prices')
      expect((await update({ ...body, name: '別の名前' })).status).toBe(409)
      await finish()
      expect(await readFile(join(flowsDir, file), 'utf8')).toBe(source())
    })
  })

  it('実行中のフローは削除しない', async () => {
    const finish = await startRun('demo-mypage')
    expect((await send('DELETE', '/api/flows/demo-mypage')).status).toBe(409)
    await finish()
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
