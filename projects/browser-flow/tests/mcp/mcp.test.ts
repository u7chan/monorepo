import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createApp } from '../../src/server/app'
import type { FlowList, PageFlow } from '../../src/shared/types'
import { demoCredentials, registerDemoAccounts } from '../../demo/accounts'
import { demoFlow, flowWith, registerPin, serve, serveDemoSite, temporaryDir } from '../helpers'

type RunReport = {
  runId: string
  status: 'running' | 'succeeded' | 'failed' | 'stopped'
  step?: { number: number; total: number; description: string }
  values?: Record<string, unknown>
  error?: string
}

let cleanups: AsyncDisposableStack
let flowsDir: string
let dataDir: string
let app: ReturnType<typeof createApp>
let origin: string
let cookie: string

function track<T extends { stop: () => unknown }>(server: T): T {
  cleanups.defer(async () => void (await server.stop()))
  return server
}

async function openApp(mcpWaitMs?: number) {
  const hostname = '127.0.0.1'
  app = createApp({
    hostname,
    flowsDir,
    dataDir,
    keysDir: join(dataDir, 'keys'),
    stepTimeoutMs: 1500,
    mcpWaitMs,
  })
  origin = track(serve((request) => app.fetch(request))).origin
}

const send = (method: string, path: string, body?: unknown) =>
  fetch(origin + path, {
    method,
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const list = async () => (await (await send('GET', '/api/flows')).json()) as FlowList

const allow = async (id: string, allowed = true) =>
  expect((await send('PUT', `/api/flows/${id}/agent`, { allowed })).status).toBe(200)

const requestToken = (issuedAt: unknown) => send('POST', '/api/mcp-token', { issuedAt })

const issue = async () => {
  const response = await requestToken((await list()).mcpTokenIssuedAt)
  return ((await response.json()) as { token: string }).token
}

async function connect(token: string, mode: 'auto' | 'legacy' = 'auto') {
  const client = new Client({ name: 'test', version: '0.0.0' }, { versionNegotiation: { mode } })
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  )
  cleanups.defer(() => client.close())
  return client
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const { content, structuredContent, isError } = await client.callTool({ name, arguments: args })
  const text = (content as { text: string }[])[0]!.text
  return { text, isError: isError === true, data: structuredContent as unknown }
}

const run = async (client: Client, flowId: string) =>
  (await call(client, 'run_flow', { flowId })).data as RunReport

const getRun = async (client: Client, runId: string) =>
  (await call(client, 'get_run', { runId })).data as RunReport

const writeFlow = (id: string, flow: PageFlow) =>
  writeFile(join(flowsDir, `${id}.json`), JSON.stringify(flow))

async function writeSlowFlow() {
  const requested = Promise.withResolvers<void>()
  const opened = Promise.withResolvers<void>()
  const slow = track(
    serve(async () => {
      requested.resolve()
      await opened.promise
      return new Response('<p>42</p>', { headers: { 'Content-Type': 'text/html' } })
    }),
  )
  await writeFlow('slow', flowWith(slow.origin, { 値: 'p' }))
  return { open: opened.resolve, requested: requested.promise }
}

beforeEach(async () => {
  cleanups = new AsyncDisposableStack()
  flowsDir = await temporaryDir()
  dataDir = await temporaryDir()
  const site = track(serveDemoSite())
  for (const id of ['demo-mypage', 'demo-login-failure'] as const)
    await writeFlow(id, await demoFlow(id, site.origin))
  await registerDemoAccounts(dataDir, join(dataDir, 'keys'), site.origin)
  await openApp()
  cookie = await registerPin(app)
})

afterEach(() => cleanups.disposeAsync())

describe.each(['auto', 'legacy'] as const)('%s クライアント', (mode) => {
  it('許可したフローを見つけて実行し、取得した値を受け取る', async () => {
    await allow('demo-mypage')
    const client = await connect(await issue(), mode)
    const { tools } = await client.listTools()
    expect(tools.map(({ name }) => name)).toEqual(['list_flows', 'run_flow', 'get_run'])
    expect((await call(client, 'list_flows')).data).toEqual({
      flows: [
        {
          id: 'demo-mypage',
          name: 'ダミーサイトの MyPage',
          description: 'ログインして会員ランクとポイントを取得する',
          fields: ['会員ランク', 'ポイント'],
          runnable: true,
          lastRun: null,
        },
      ],
    })
    const { text, data } = await call(client, 'run_flow', { flowId: 'demo-mypage' })
    expect(data).toMatchObject({
      status: 'succeeded',
      values: { 会員ランク: 'ゴールド', ポイント: '12,480 pt' },
    })
    expect(JSON.parse(text)).toEqual(data)
    for (const secret of Object.values(demoCredentials['demo-mypage']))
      expect(text).not.toContain(secret)
    const { runId } = data as RunReport
    expect((await call(client, 'list_flows')).data).toMatchObject({
      flows: [{ lastRun: { runId, status: 'succeeded' } }],
    })
    expect(await getRun(client, runId)).toEqual(data as RunReport)
  })
})

describe('実行の結果', () => {
  it('値の名前で、ドットを含む名前とオブジェクトの中の名前を区別する', async () => {
    const flow = flowWith('https://example.com/', { 'user.name': 'p' }, [
      { kind: 'extract', fields: [{ name: 'name', css: 'b' }], group: 'user' },
    ])
    await writeFlow('grouped', flow)
    await allow('grouped')
    const client = await connect(await issue())
    expect((await call(client, 'list_flows')).data).toMatchObject({
      flows: [{ fields: ['user.name', 'user\\.name'] }],
    })
  })

  it('失敗したときは、止まった手順と理由を返し、ログと画面は返さない', async () => {
    await allow('demo-login-failure')
    const client = await connect(await issue())
    const { text, data } = await call(client, 'run_flow', { flowId: 'demo-login-failure' })
    expect(data).toMatchObject({
      status: 'failed',
      step: { number: 5, total: 5, description: '「ポイント」を取得する' },
      error: '時間内に終わりませんでした',
    })
    expect(Object.keys(data as object).toSorted()).toEqual(
      ['error', 'finishedAt', 'flowId', 'runId', 'startedAt', 'status', 'step'].toSorted(),
    )
    expect(text).not.toContain(demoCredentials['demo-login-failure'].パスワード)
  })

  it('待ち時間を超えると実行中と返し、続きを get_run で受け取れる', async () => {
    const { open } = await writeSlowFlow()
    await openApp(300)
    await allow('slow')
    const client = await connect(await issue())
    const { runId, status } = await run(client, 'slow')
    expect(status).toBe('running')
    expect(await getRun(client, runId)).toMatchObject({ status: 'running', step: { number: 1 } })
    open()
    let report = await getRun(client, runId)
    while (report.status === 'running') report = await getRun(client, runId)
    expect(report).toMatchObject({ runId, status: 'succeeded', values: { 値: '42' } })
  })

  it('画面で中止された実行は、止まった手順とともに中止と返す', async () => {
    const { requested } = await writeSlowFlow()
    await openApp(300)
    await allow('slow')
    const client = await connect(await issue())
    const { runId } = await run(client, 'slow')
    await requested
    expect((await send('DELETE', `/api/runs/${runId}`)).status).toBe(202)
    let report = await getRun(client, runId)
    while (report.status === 'running') report = await getRun(client, runId)
    expect(report).toMatchObject({ runId, status: 'stopped', step: { number: 1, total: 2 } })
  })

  it('待っている接続が切れても、実行を続ける', async () => {
    const { open, requested } = await writeSlowFlow()
    await allow('slow')
    const client = await connect(await issue())
    const controller = new AbortController()
    const call = client.callTool(
      { name: 'run_flow', arguments: { flowId: 'slow' } },
      { signal: controller.signal },
    )
    const rejected = expect(call).rejects.toThrow()
    await requested
    controller.abort()
    await rejected
    open()
    let flow
    do {
      await Bun.sleep(50)
      flow = (await list()).flows.find(({ id }) => id === 'slow')
    } while (!flow?.lastRun)
    expect(flow.lastSuccess?.values).toEqual({ 値: '42' })
  })

  it('新しい実行で上書きされた runId は、そのことを伝える', async () => {
    await allow('demo-mypage')
    const client = await connect(await issue())
    const first = await run(client, 'demo-mypage')
    await run(client, 'demo-mypage')
    const { isError, text } = await call(client, 'get_run', { runId: first.runId })
    expect([isError, text.includes('上書き')]).toEqual([true, true])
  })
})

describe('実行できないとき', () => {
  it('画面と MCP のどちらで実行中でも、追加の実行を断る', async () => {
    const { open } = await writeSlowFlow()
    await openApp(100)
    await allow('slow')
    await allow('demo-mypage')
    const client = await connect(await issue())
    expect((await run(client, 'slow')).status).toBe('running')
    expect((await send('POST', '/api/flows/demo-mypage/run')).status).toBe(409)
    expect(await call(client, 'run_flow', { flowId: 'demo-mypage' })).toMatchObject({
      isError: true,
      text: '別のフローを実行中です',
    })
    open()
  })

  it('必要な値が揃っていないフローは、実行できないことを一覧で示し、実行を断る', async () => {
    await writeFlow('no-key', await demoFlow('demo-mypage', origin))
    await allow('no-key')
    const client = await connect(await issue())
    expect((await call(client, 'list_flows')).data).toMatchObject({ flows: [{ runnable: false }] })
    expect((await call(client, 'run_flow', { flowId: 'no-key' })).isError).toBe(true)
  })
})

describe('フローごとの許可', () => {
  it('許可していないフローは、一覧、実行、結果のどれからも見えない', async () => {
    await allow('demo-mypage')
    const client = await connect(await issue())
    const { runId } = await run(client, 'demo-mypage')
    await allow('demo-mypage', false)
    const unknown = await call(client, 'run_flow', { flowId: 'unknown' })
    expect((await call(client, 'list_flows')).data).toEqual({ flows: [] })
    expect(await call(client, 'run_flow', { flowId: 'demo-mypage' })).toEqual(unknown)
    expect(await call(client, 'get_run', { runId })).toEqual(
      await call(client, 'get_run', { runId: 'unknown' }),
    )
  })

  it('実行中に許可を外すと、続きも値も返さない', async () => {
    const { open } = await writeSlowFlow()
    await openApp(100)
    await allow('slow')
    const client = await connect(await issue())
    const { runId } = await run(client, 'slow')
    await allow('slow', false)
    expect((await call(client, 'get_run', { runId })).isError).toBe(true)
    open()
  })

  it('起動し直しても残り、フローを削除すると消え、同じ ID で戻しても許可されない', async () => {
    const path = join(flowsDir, 'demo-mypage.json')
    const source = await readFile(path, 'utf8')
    await allow('demo-mypage')
    await openApp()
    const allowed = async () =>
      (await list()).flows.filter(({ agentAllowed }) => agentAllowed).map(({ id }) => id)
    expect(await allowed()).toEqual(['demo-mypage'])
    await send('DELETE', '/api/flows/demo-mypage')
    await writeFile(path, source)
    expect(await allowed()).toEqual([])
  })

  it('知らないフローと、正しくない指定を断る', async () => {
    expect((await send('PUT', '/api/flows/unknown/agent', { allowed: true })).status).toBe(404)
    expect((await send('PUT', '/api/flows/demo-mypage/agent', { allowed: 1 })).status).toBe(400)
  })
})

describe('トークン', () => {
  const post = (headers: Record<string, string>) =>
    fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: '{}',
    })
  const statusOf = async (token: string) =>
    (await post({ Authorization: `Bearer ${token}` })).status

  it('発行していないとき、付けないとき、違うとき、PIN のログインだけのときは断る', async () => {
    expect(await statusOf('a')).toBe(401)
    await issue()
    expect((await post({})).status).toBe(401)
    expect(await statusOf('a')).toBe(401)
    expect((await post({ Cookie: cookie })).status).toBe(401)
  })

  it('発行し直すと前のトークンを、失効すると今のトークンを使えなくする', async () => {
    const first = await issue()
    expect(await statusOf(first)).not.toBe(401)
    const second = await issue()
    expect([await statusOf(first), (await statusOf(second)) === 401]).toEqual([401, false])
    expect((await list()).mcpTokenIssuedAt).toBeString()
    expect((await send('DELETE', '/api/mcp-token')).status).toBe(200)
    expect(await statusOf(second)).toBe(401)
    expect((await list()).mcpTokenIssuedAt).toBeNull()
  })

  it('古い画面から発行しても、使っているトークンを失効させない', async () => {
    const token = await issue()
    const { mcpTokenIssuedAt } = await list()
    expect((await requestToken(null)).status).toBe(409)
    expect((await requestToken(undefined)).status).toBe(400)
    expect(await statusOf(token)).not.toBe(401)
    await send('DELETE', '/api/mcp-token')
    expect((await requestToken(mcpTokenIssuedAt)).status).toBe(409)
    expect((await list()).mcpTokenIssuedAt).toBeNull()
  })

  it('画面用の API には使えない', async () => {
    const headers = {
      Authorization: `Bearer ${await issue()}`,
      'Content-Type': 'application/json',
    }
    expect((await fetch(`${origin}/api/flows`, { headers })).status).toBe(401)
    expect((await fetch(`${origin}/api/mcp-token`, { method: 'POST', headers })).status).toBe(401)
  })

  it('元の文字を保存せず、ファイルは本人だけが読める', async () => {
    const token = await issue()
    const path = join(dataDir, '.mcp-token.json')
    expect(await readFile(path, 'utf8')).not.toContain(token)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })
})
