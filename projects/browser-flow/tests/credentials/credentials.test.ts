import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { demoAccount } from '../../demo/site'
import { createApp } from '../../src/server/app'
import { createSecretKey } from '../../src/server/credentials/secret-key'
import type { FlowList, PageAction, PageView } from '../../src/shared/types'
import { demoSecrets, registerPin, serveDemoSite, temporaryDir } from '../helpers'

const base = 'http://127.0.0.1:3000'
let site: ReturnType<typeof serveDemoSite>
let flowsDir: string
let dataDir: string
let keysDir: string
let app: ReturnType<typeof createApp>
let cookie: string

const openApp = (secretKey?: string) =>
  createApp({
    hostname: '127.0.0.1',
    flowsDir,
    dataDir,
    keysDir,
    secrets: demoSecrets,
    secretKey,
    stepTimeoutMs: 1500,
  })

const send = async (method: string, path: string, body?: unknown) =>
  app.request(base + path, {
    method,
    headers: { Origin: base, 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  })

const list = async () => (await (await send('GET', '/api/flows')).json()) as FlowList

const fill = (label: string, credential: string): PageAction => ({
  kind: 'fill',
  target: { by: 'label', label },
  credential,
})
const login: PageAction[] = [
  fill('ID', '会員 ID'),
  fill('パスワード', 'パスワード'),
  { kind: 'click', target: { by: 'role', role: 'button', name: 'ログイン' } },
]
const flowOf = (origin = site.origin) => ({
  url: `${origin}/login`,
  name: 'MyPage',
  actions: login,
  fields: [{ name: 'ポイント', css: '.point-value' }],
})

const register = (owner: string, name: string, value: string, origin = site.origin) =>
  send('PUT', `/api/credentials/${owner}`, { origin, name, value })

const removeKey = (owner: string, name: string) =>
  send('DELETE', `/api/credentials/${owner}?${new URLSearchParams({ origin: site.origin, name })}`)

async function registerAccount(owner: string) {
  expect((await register(owner, '会員 ID', demoAccount.id)).status).toBe(200)
  expect((await register(owner, 'パスワード', demoAccount.password)).status).toBe(200)
}

async function saveDraft() {
  const content = { url: `${site.origin}/login`, name: '', steps: [], fields: [] }
  const response = await send('POST', '/api/drafts', { id: null, version: null, content })
  return (await response.json()) as { id: string; savedAt: string }
}

const removeDraft = ({ id, savedAt }: { id: string; savedAt: string }) =>
  send('DELETE', `/api/drafts/${id}?version=${encodeURIComponent(savedAt)}`)

async function saveFlow(query = '') {
  const response = await send('POST', `/api/flows${query}`, flowOf())
  expect(response.status).toBe(201)
  return ((await response.json()) as { id: string }).id
}

async function runToEnd(id: string) {
  expect((await send('POST', `/api/flows/${id}/run`)).status).toBe(202)
  while (true) {
    const flow = (await list()).flows.find((item) => item.id === id)!
    if (flow.lastRun) return flow
    await Bun.sleep(50)
  }
}

const keyPath = () => join(keysDir, 'secret-key')

const storedFiles = () => readdir(join(dataDir, 'credentials'))

beforeAll(() => {
  site = serveDemoSite()
})

afterAll(() => site.stop())

beforeEach(async () => {
  flowsDir = await temporaryDir()
  dataDir = await temporaryDir()
  keysDir = join(await temporaryDir(), 'keys')
  app = openApp()
  cookie = await registerPin(app)
})

describe('シークレットの登録', () => {
  it('下書きに登録した値でログインを確かめ、保存したフローに引き継いで実行する', async () => {
    const draft = await saveDraft()
    await registerAccount(draft.id)
    const { url, actions } = flowOf()
    const opened = await send('POST', '/api/pages', { id: draft.id, url, actions })
    const view = (await opened.json()) as PageView
    expect(view.stopped).toBeNull()
    expect(view.shots.at(-1)?.texts.map(({ text }) => text)).toContain('12,480 pt')

    const id = await saveFlow(`?draft=${draft.id}`)
    expect(id).toBe(draft.id)
    expect((await removeDraft(draft)).status).toBe(200)
    expect(await storedFiles()).toEqual([`${id}.json`])
    app = openApp()
    const flow = await runToEnd(id)
    expect(flow).toMatchObject({
      lastSuccess: { values: { ポイント: '12,480 pt' } },
      missingCredentials: [],
      editable: { actions: login },
    })
    expect(flow.lastRun?.steps[2]).toBe('「パスワード」にシークレット「パスワード」を入力する')
  })

  it('値を平文で保存せず、API からも返さない', async () => {
    const id = await saveFlow()
    await registerAccount(id)
    const path = join(dataDir, 'credentials', `${id}.json`)
    const shown = [
      await readFile(path, 'utf8'),
      JSON.stringify(await list()),
      JSON.stringify(await runToEnd(id)),
    ].join('\n')
    for (const value of Object.values(demoAccount)) {
      expect(shown).not.toContain(value)
      expect(shown).not.toContain(Buffer.from(value).toString('base64'))
    }
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect((await list()).credentials).toEqual(
      ['会員 ID', 'パスワード'].map((name) => ({ owner: id, origin: site.origin, name })),
    )
  })

  it('同時に登録しても失わず、同じ Key は上書きする', async () => {
    const id = await saveFlow()
    await register(id, 'パスワード', 'wrong')
    await Promise.all([
      register(id, '会員 ID', demoAccount.id),
      register(id, 'パスワード', demoAccount.password),
    ])
    expect((await list()).credentials).toHaveLength(2)
    expect((await runToEnd(id)).lastRun?.status).toBe('succeeded')
  })

  it('Key を削除すると、足りない Key を示して実行を断る', async () => {
    const id = await saveFlow()
    await registerAccount(id)
    expect((await removeKey(id, 'パスワード')).status).toBe(200)
    expect((await list()).flows[0]?.missingCredentials).toEqual(['パスワード'])
    const response = await send('POST', `/api/flows/${id}/run`)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'シークレットが登録されていません: パスワード',
    })
  })

  it('知らないフローと、正しくない内容を断る', async () => {
    const id = await saveFlow()
    expect((await register('unknown', 'KEY', 'x')).status).toBe(404)
    expect((await register('..%2Fx', 'KEY', 'x')).status).toBe(404)
    expect((await register(id, ' ', 'x')).status).toBe(400)
    expect((await register(id, 'KEY', '')).status).toBe(400)
    expect((await register(id, 'KEY', 'x', `${site.origin}/login`)).status).toBe(400)
    expect((await list()).credentials).toEqual([])
  })
})

describe('シークレットを使える範囲', () => {
  it('フローの URL を別のサイトに変えると使えなくなり、消える', async () => {
    const id = await saveFlow()
    await registerAccount(id)
    const other = serveDemoSite()
    const { url, actions } = flowOf(other.origin)
    const opened = await send('POST', '/api/pages', { id, url, actions })
    expect(((await opened.json()) as PageView).stopped).toContain('登録されていません')
    const change = { before: (await list()).flows[0]?.editable, after: flowOf(other.origin) }
    expect((await send('PUT', `/api/flows/${id}`, change)).status).toBe(200)
    await other.stop()
    expect((await list()).flows[0]?.missingCredentials).toEqual(['会員 ID', 'パスワード'])
    expect(await storedFiles()).toEqual([])
  })

  it('保存済みのフローの値は、新しいフローに引き継がない', async () => {
    const id = await saveFlow()
    await registerAccount(id)
    const content = { url: flowOf().url, name: '', steps: [], fields: [] }
    await send('POST', '/api/drafts', { id, version: null, content })
    const copied = await saveFlow(`?draft=${id}`)
    expect(await storedFiles()).toEqual([`${id}.json`])
    const flow = (await list()).flows.find((item) => item.id === copied)
    expect(flow?.missingCredentials).toEqual(['会員 ID', 'パスワード'])
  })

  it('環境変数の名前を指定しても、その値は使わない', async () => {
    const id = await saveFlow()
    const opened = await send('POST', '/api/pages', {
      id,
      url: flowOf().url,
      actions: [fill('ID', 'DEMO_ID')],
    })
    expect(((await opened.json()) as PageView).stopped).toContain('登録されていません')
  })

  it('保存されたファイルの行を別の Key に移しても、復号しない', async () => {
    const id = await saveFlow()
    await registerAccount(id)
    const path = join(dataDir, 'credentials', `${id}.json`)
    const [first, second] = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify([{ ...first, value: second.value }, second]))
    const response = await send('POST', `/api/flows/${id}/run`)
    expect(response.status).toBe(409)
    expect(JSON.stringify(await response.json())).toContain('復号できません')
  })

  it('フローを削除すると一緒に消え、下書きだけの削除ではフローの分を残す', async () => {
    const id = await saveFlow()
    await registerAccount(id)
    const content = { url: flowOf().url, name: '', steps: [], fields: [] }
    const saved = await send('POST', '/api/drafts', { id, version: null, content })
    await removeDraft((await saved.json()) as { id: string; savedAt: string })
    expect(await storedFiles()).toEqual([`${id}.json`])
    await send('DELETE', `/api/flows/${id}`)
    expect(await storedFiles()).toEqual([])
  })
})

describe('暗号鍵', () => {
  it('最初の登録で本人だけが読める鍵を作り、起動し直しても使い続ける', async () => {
    const id = await saveFlow()
    expect((await list()).secretKeyProblem).toBeNull()
    expect(await Bun.file(keyPath()).exists()).toBe(false)
    await registerAccount(id)
    const key = await readFile(keyPath(), 'utf8')
    expect(key).toMatch(/^[a-f0-9]{64}\n$/)
    expect((await stat(keyPath())).mode & 0o777).toBe(0o600)
    expect((await stat(keysDir)).mode & 0o777).toBe(0o700)
    app = openApp()
    expect((await runToEnd(id)).lastRun?.status).toBe('succeeded')
    await register(id, '追加', 'x')
    expect(await readFile(keyPath(), 'utf8')).toBe(key)
  })

  it('最初の登録が重なっても、鍵を 1 つだけ作る', async () => {
    const id = await saveFlow()
    await Promise.all([
      register(id, '会員 ID', demoAccount.id),
      register(id, 'パスワード', demoAccount.password),
    ])
    expect((await runToEnd(id)).lastRun?.status).toBe('succeeded')
  })

  it('別々のサーバーが同時に作っても、先にできた鍵を全員が使う', async () => {
    const servers = Array.from({ length: 5 }, () => createSecretKey(keysDir))
    const ciphers = await Promise.all(servers.map(({ create }) => create()))
    const values = ciphers.map((cipher) => cipher.encrypt('x', 'place'))
    const reopened = (await createSecretKey(keysDir).read())!
    expect(values.map((value) => reopened.decrypt(value, 'place'))).toEqual(Array(5).fill('x'))
    expect(await readdir(keysDir)).toEqual(['secret-key'])
    expect((await stat(keyPath())).mode & 0o777).toBe(0o600)
  })

  it('別々のサーバーで最初の登録が重なっても、起動し直して両方を使える', async () => {
    const ids = [await saveFlow(), await saveFlow()]
    const apps = [openApp(), openApp()]
    await Promise.all(
      ids.map(async (id, index) => {
        const response = await apps[index]!.request(`${base}/api/credentials/${id}`, {
          method: 'PUT',
          headers: { Origin: base, 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ origin: site.origin, name: 'ID', value: 'x' }),
        })
        expect(response.status).toBe(200)
      }),
    )
    app = openApp()
    for (const id of ids) {
      const opened = await send('POST', '/api/pages', {
        id,
        url: flowOf().url,
        actions: [fill('ID', 'ID')],
      })
      expect(((await opened.json()) as PageView).stopped).toBeNull()
    }
  })

  it('なくなっても作り直さず、戻せば使え、すべて削除すれば登録し直せる', async () => {
    const id = await saveFlow()
    await registerAccount(id)
    const key = await readFile(keyPath(), 'utf8')
    await rm(keyPath())
    const { secretKeyProblem, problems } = await list()
    expect(secretKeyProblem).toContain('暗号鍵が見つかりません')
    expect(problems.map(({ file }) => file)).toEqual(['secret-key'])
    expect((await register(id, 'KEY', 'x')).status).toBe(409)
    const refused = await send('POST', `/api/flows/${id}/run`)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: secretKeyProblem })
    expect(await Bun.file(keyPath()).exists()).toBe(false)

    await writeFile(keyPath(), key)
    expect((await list()).secretKeyProblem).toBeNull()
    expect((await runToEnd(id)).lastRun?.status).toBe('succeeded')

    await rm(keyPath())
    await removeKey(id, '会員 ID')
    await removeKey(id, 'パスワード')
    await registerAccount(id)
    expect(await readFile(keyPath(), 'utf8')).not.toBe(key)
    expect((await list()).secretKeyProblem).toBeNull()
  })

  it('壊れていても上書きしない', async () => {
    const id = await saveFlow()
    await registerAccount(id)
    await writeFile(keyPath(), 'broken')
    expect((await list()).secretKeyProblem).toContain('読めません')
    expect((await register(id, 'KEY', 'x')).status).toBe(409)
    expect(await readFile(keyPath(), 'utf8')).toBe('broken')
  })

  it('保存できなければ、登録を断る', async () => {
    const id = await saveFlow()
    await writeFile(keysDir, '')
    app = openApp()
    expect((await register(id, 'KEY', 'x')).status).toBe(409)
    expect(await list()).toMatchObject({ credentials: [] })
  })

  it('環境変数があれば、そちらを使い、ファイルを作らない', async () => {
    const id = await saveFlow()
    app = openApp('a1'.repeat(32))
    await registerAccount(id)
    expect((await runToEnd(id)).lastRun?.status).toBe('succeeded')
    expect(await Bun.file(keyPath()).exists()).toBe(false)
    await register(id, '追加', 'x')
    app = openApp()
    expect((await list()).secretKeyProblem).toContain('暗号鍵が見つかりません')
  })

  it('変わったら復号できないことを伝え、上書きすれば使える', async () => {
    const id = await saveFlow()
    await registerAccount(id)
    app = openApp('b2'.repeat(32))
    const response = await send('POST', `/api/flows/${id}/run`)
    expect(response.status).toBe(409)
    expect(JSON.stringify(await response.json())).toContain('暗号鍵を元に戻す')
    await registerAccount(id)
    expect((await runToEnd(id)).lastRun?.status).toBe('succeeded')
  })

  it('形が正しくなければ起動しない', () => {
    expect(() => openApp('short')).toThrow('64 桁')
  })

  it('壊れたファイルは問題として知らせ、一覧は返す', async () => {
    const id = await saveFlow()
    await registerAccount(id)
    await writeFile(join(dataDir, 'credentials', `${id}.json`), '{')
    const { flows, problems } = await list()
    expect(flows).toHaveLength(1)
    expect(problems.map(({ file }) => file)).toEqual([`credentials/${id}.json`])
  })
})
