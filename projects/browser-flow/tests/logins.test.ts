import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { openBrowser, openPage } from '../src/server/browser'
import { readActions } from '../src/server/flows/actions'
import { createLogins } from '../src/server/logins'
import { inspectPage } from '../src/server/pages/inspect'
import { createRecords } from '../src/server/runs/records'
import { runFlow } from '../src/server/runs/run-flow'
import { createRuns } from '../src/server/runs/runs'
import { createService } from '../src/server/service'
import type { PageAction, StepDetail } from '../src/shared/types'
import { colorAt, click, fillSecret, flowWith, serve, temporaryDir } from './helpers'

const userId = 'secret-user'
let server: ReturnType<typeof serve>
let logins: ReturnType<typeof createLogins>
let loginCount: number
let session: number | null
let isOpenable: boolean
let staysOnUrl: boolean
let rotates: boolean
let hashSession: number
let isBroken: number | null

const actions: PageAction[] = [
  fillSecret('ID'),
  { ...(click('ログイン') as PageAction & { kind: 'click' }), endsLogin: true },
]
const credentialsOf = (id = userId) => new Map([['ID', id]])

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(`<!doctype html><meta charset="utf-8"><body style="margin:0">${body}`, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  })

const form =
  '<form method="post"><label>ID <input name="id"></label><button>ログイン</button></form>'

const hashPage = (valid: number) => `<main></main><script>
  function show() {
    const isIn = document.cookie === 'in=${valid}'
    location.replace(isIn ? '#/home' : '#/login')
    document.querySelector('main').innerHTML = isIn
      ? '<p>値</p>'
      : '<p>未ログイン</p><button onclick="logIn()">ログイン</button>'
  }
  function logIn() {
    document.cookie = 'in=${valid}'
    show()
  }
  show()
</script>`

beforeEach(() => {
  logins = createLogins()
  loginCount = 0
  session = null
  isOpenable = true
  staysOnUrl = false
  rotates = false
  hashSession = 0
  isBroken = null
  server = serve(async (request) => {
    const { pathname } = new URL(request.url)
    if (hashSession) return html(hashPage(hashSession))
    const home = staysOnUrl ? '/' : '/home'
    if (pathname === '/favicon.ico') return new Response(null, { status: 404 })
    if (request.method === 'POST') {
      loginCount++
      if ((await request.formData()).get('id') !== userId) return html(form)
      session = Math.random()
      return new Response(null, {
        status: 303,
        headers: { Location: home, 'Set-Cookie': `s=${session}` },
      })
    }
    const isIn = session !== null && request.headers.get('Cookie') === `s=${session}`
    if (pathname !== home || !isIn) {
      if (pathname === '/home') return Response.redirect('/')
      return html(form)
    }
    if (!isOpenable) return new Response('', { status: 403 })
    if (isBroken === session) return html('エラー: 再度ログインしてください')
    if (rotates) session = Math.random()
    return html(
      `<div style="width:200px;height:40px;background:#fff">${userId}</div><p>値</p><button>次へ</button>`,
      rotates ? { 'Set-Cookie': `s=${session}` } : {},
    )
  })
})

afterEach(() => server.stop())

async function inspect({ id = userId, extra = [] as PageAction[], saved = ['p'] } = {}) {
  const credentials = credentialsOf(id)
  const all = [...actions, ...extra]
  const login = logins.open({ owner: 'a', url: server.origin, actions: all, credentials })
  let resumed = 0
  const view = await inspectPage(
    { url: server.origin, actions: all, saved },
    {
      timeoutMs: 1500,
      credentials,
      login,
      onResume: (count) => {
        resumed = count
      },
    },
  )
  return { ...view, resumed }
}

async function run(all = actions, css = 'p', stopAt?: number) {
  const credentials = credentialsOf()
  const flow = flowWith(server.origin, { 値: css }, all)
  const login = logins.open({ owner: 'a', url: server.origin, actions: all, credentials })
  const details: StepDetail[] = []
  const steps: number[] = []
  const stopping = new AbortController()
  const outcome = await runFlow(flow, {
    signal: stopping.signal,
    credentials,
    login,
    stepTimeoutMs: 1500,
    onStep(step) {
      steps.push(step)
      if (step === stopAt) stopping.abort()
    },
    onDetail: (detail) => details.push(detail),
  })
  return { outcome, details: JSON.stringify(details), steps }
}

describe('ログインの使い回し', () => {
  it('ログインより前で値を取るなら、値が欠けないよう毎回ログインする', () => {
    const take: PageAction = { kind: 'extract', fields: [{ name: 'a', css: 'p' }] }
    const open = (all: PageAction[]) =>
      logins.open({ owner: 'a', url: server.origin, actions: all, credentials: credentialsOf() })
    expect(open([take, ...actions])).toBeNull()
    expect(open([...actions, take])?.count).toBe(2)
  })

  it.each<[string, PageAction, number]>([
    ['押せるのを待つ間', { kind: 'click', target: { by: 'css', css: '#missing' } }, 100],
    ['値を取得した直後', { kind: 'extract', fields: [{ name: 'a', css: 'p' }] }, 0],
  ])('写真で選んだログインのあと、%sに中止しても、次はログインを飛ばす', async (_, next, wait) => {
    const stopping = new AbortController()
    const css = (place: string): PageAction & { kind: 'click' } => ({
      kind: 'click',
      target: { by: 'css', css: place },
    })
    const all = [fillSecret('ID'), { ...css('css:light=button'), endsLogin: true as const }, next]
    const credentials = credentialsOf()
    const open = () => logins.open({ owner: 'a', url: server.origin, actions: all, credentials })
    let count = 0
    const inspecting = inspectPage(
      { url: server.origin, actions: all },
      {
        timeoutMs: 15_000,
        credentials,
        login: open(),
        signal: stopping.signal,
        onShot() {
          if (++count !== 3) return
          if (wait) setTimeout(() => stopping.abort(), wait)
          else stopping.abort()
        },
      },
    )
    await expect(inspecting).rejects.toThrow()
    let resumed = 0
    await inspectPage(
      { url: server.origin, actions: all },
      {
        timeoutMs: 1500,
        credentials,
        login: open(),
        onResume: (skipped) => {
          resumed = skipped
        },
      },
    )
    expect([resumed, loginCount]).toEqual([2, 1])
  })

  it.each([
    ['撮影が終わった直後', 0],
    ['押せるのを待つ間', 200],
  ])('%sに中止したら、そのあと押せるようになるボタンも押さない', async (_, wait) => {
    const pressed: string[] = []
    const late = serve((request) => {
      const { pathname } = new URL(request.url)
      if (request.method === 'POST') pressed.push(pathname)
      return html(`<button id="in">ログイン</button><button id="buy" disabled>買う</button><script>
        const [login, buy] = document.querySelectorAll('button')
        login.onclick = () => setTimeout(() => { buy.disabled = false }, ${wait ? 1500 : 0})
        buy.onclick = () => fetch('/buy', { method: 'POST', keepalive: true })
      </script>`)
    })
    const all: PageAction[] = [
      { kind: 'click', target: { by: 'css', css: '#in' }, endsLogin: true },
      { kind: 'click', target: { by: 'css', css: '#buy' } },
    ]
    const stopping = new AbortController()
    const login = logins.open({
      owner: 'b',
      url: late.origin,
      actions: all,
      credentials: new Map(),
    })!
    const slowLogin = {
      ...login,
      finish: async (...args: Parameters<typeof login.finish>) => {
        await Bun.sleep(1500)
        return login.finish(...args)
      },
    }
    let count = 0
    try {
      const inspecting = inspectPage(
        { url: late.origin, actions: all },
        {
          timeoutMs: 5000,
          login: slowLogin,
          signal: stopping.signal,
          onShot() {
            if (++count < 2) return
            if (wait) setTimeout(() => stopping.abort(), wait)
            else stopping.abort()
          },
        },
      )
      await expect(inspecting).rejects.toThrow()
      await Bun.sleep(1500)
      expect(pressed).toEqual([])
    } finally {
      await late.stop()
    }
  })

  it('確かめたあとは、確かめるときも実行するときもログインを飛ばす', async () => {
    expect(await inspect()).toMatchObject({ resumed: 0, shots: { length: 3 }, stopped: null })
    expect(await inspect()).toMatchObject({
      resumed: 2,
      shots: { length: 1 },
      actions,
      saved: [{ css: 'p', text: '値' }],
    })
    const { outcome, details, steps } = await run()
    expect(outcome).toEqual({ status: 'succeeded', values: { 値: '値' } })
    expect(steps).toEqual([0, 1, 2, 3])
    expect(details).toContain('ログイン済みの状態で')
    expect(loginCount).toBe(1)
  })

  it('ログイン済みで始めても、入力しなかったシークレットを写真で伏せる', async () => {
    await inspect()
    const { shots, resumed } = await inspect()
    expect(resumed).toBe(2)
    const { image, texts } = shots[0]!
    const browser = await openBrowser()
    const color = await (await openPage(browser, 1500)).evaluate(colorAt, { image, x: 190, y: 35 })
    await browser.close()
    expect(color).toEqual([0, 0, 0])
    expect(JSON.stringify(texts)).not.toContain(userId)
  })

  it.each([false, true])(
    '切れていたら、ログインし直して続ける（URL が変わらないサイト: %p）',
    async (stays) => {
      staysOnUrl = stays
      await inspect()
      session = null
      const { outcome, details } = await run()
      expect(outcome.status).toBe('succeeded')
      expect(details).toContain('ログインからやり直します')
      expect(loginCount).toBe(2)
    },
  )

  it('# より後ろだけが変わるサイトでも、切れていれば値を取らずにログインし直す', async () => {
    hashSession = 1
    const only = [actions[1]!]
    const start = () => {
      const login = logins.open({
        owner: 'a',
        url: server.origin,
        actions: only,
        credentials: new Map(),
      })
      const flow = flowWith(server.origin, { 値: 'p' }, only)
      return runFlow(flow, { login, stepTimeoutMs: 1500 }).then((outcome) => ({
        outcome,
        hasExpired: login!.hasExpired(),
      }))
    }
    const success = { status: 'succeeded' as const, values: { 値: '値' } }
    expect(await start()).toEqual({ outcome: success, hasExpired: false })
    hashSession = 2
    expect(await start()).toEqual({ outcome: success, hasExpired: true })
  })

  it('ログインからやり直すと、先に始まっていた処理の状態で上書きされない', async () => {
    const credentials = credentialsOf()
    const request = { owner: 'a', url: server.origin, actions, credentials }
    const browser = await openBrowser()
    const page = await openPage(browser, 1500)
    await page.goto('data:text/html,ok')
    const older = logins.open(request)!
    await older.arrive(page)
    const fresh = logins.open({ ...request, fresh: true })!
    await older.finish(true, page)
    expect(await logins.open(request)!.resume(browser, 1500)).toBeNull()
    await fresh.arrive(page)
    await fresh.finish(true, page)
    await older.finish(false, page)
    expect(await logins.open({ ...request, fresh: true })!.resume(browser, 1500)).toBeNull()
    await browser.close()
  })

  it('ログイン後の URL を直接開けなければ、ログインし直す', async () => {
    await inspect({ saved: [] })
    isOpenable = false
    expect(await inspect({ saved: [] })).toMatchObject({ resumed: 0 })
    expect(loginCount).toBe(2)
  })

  it('開くたびに Cookie が変わるサイトでも続けて使える', async () => {
    rotates = true
    for (let count = 0; count < 3; count++) expect((await inspect()).stopped).toBeNull()
    expect(loginCount).toBe(1)
  })

  it('失敗したログインは覚えない', async () => {
    await inspect({ id: 'wrong' })
    expect(await inspect({ id: 'wrong' })).toMatchObject({ resumed: 0 })
    expect(loginCount).toBe(2)
  })

  it('シークレットを変えたら使わない', async () => {
    await inspect()
    expect(await inspect({ id: 'other' })).toMatchObject({ resumed: 0 })
  })

  it('ログイン後の手順を変えても使い、そこで失敗したら次はログインからやり直す', async () => {
    await inspect()
    expect(await inspect({ extra: [click('次へ')] })).toMatchObject({ resumed: 2, stopped: null })
    const failed = await inspect({ extra: [click('ない')] })
    expect(failed).toMatchObject({ resumed: 2, shots: { length: 1 } })
    expect(failed.stopped).toContain('止まりました')
    expect(loginCount).toBe(1)
    expect(await inspect()).toMatchObject({ resumed: 0 })
  })

  describe('失敗したらログインからやり直す設定', () => {
    const retrying = [actions[0]!, { ...actions[1]!, retriesLogin: true } as PageAction]

    it('ログイン済みで始めて失敗したら、ログインを捨てて最初から成功させる', async () => {
      await inspect()
      isBroken = session
      expect((await run()).outcome.status).toBe('failed')
      expect(loginCount).toBe(1)
      isBroken = null
      await inspect()
      isBroken = session
      const { outcome, details, steps } = await run(retrying)
      expect(outcome).toEqual({ status: 'succeeded', values: { 値: '値' } })
      expect(steps).toEqual([0, 1, 2, 3, 0, 1, 2, 3])
      expect(details).toContain('手順 4 で失敗したため、最初からやり直します')
      expect(loginCount).toBe(3)
      expect((await run(retrying)).steps).toEqual([0, 1, 2, 3])
      expect(loginCount).toBe(3)
    })

    it('始めたあとに別の処理がログインし直していたら、それを消さず、やり直しにも使う', async () => {
      rotates = true
      await inspect()
      const credentials = credentialsOf()
      const request = { owner: 'a', url: server.origin, actions: retrying, credentials }
      const browser = await openBrowser()
      const older = logins.open(request)!
      const { page } = (await older.resume(browser, 1500))!
      logins.forget('a')
      await inspect()
      await older.finish(false, page)
      older.restart()
      const again = await older.resume(browser, 1500)
      await older.finish(true, again!.page)
      expect(await inspect()).toMatchObject({ resumed: 2 })
      expect(loginCount).toBe(2)
      await browser.close()
    })

    it.each([
      ['ログアウトした', false],
      ['ログインし直した', true],
    ])('新しいログインを使ったあとに%sら、前の状態で上書きしない', async (_, logsIn) => {
      await inspect()
      const request = { owner: 'a', url: server.origin, actions, credentials: credentialsOf() }
      const browser = await openBrowser()
      const older = logins.open(request)!
      logins.forget('a')
      await inspect()
      const { page } = (await older.resume(browser, 1500))!
      logins.forget('a')
      if (logsIn) await inspect()
      await older.finish(true, page)
      await browser.close()
      expect(logins.has('a')).toBe(logsIn)
      if (logsIn) expect(await inspect()).toMatchObject({ resumed: 2 })
    })

    it('ログインしたあとに中止したら次から使い、ログイン済みで始めて中止したら捨てる', async () => {
      const stopped = { outcome: { status: 'stopped' }, steps: [0, 1, 2, 3] }
      expect(await run(retrying, 'p', 3)).toMatchObject(stopped)
      expect(await run(retrying, 'p', 3)).toMatchObject(stopped)
      expect(loginCount).toBe(1)
      expect((await run(retrying)).outcome.status).toBe('succeeded')
      expect(loginCount).toBe(2)
    })

    it.each([
      ['ログインから始めたなら覚え', false],
      ['ログイン済みで始めたなら捨て', true],
    ])('成功の後始末でログインを読む間に中止したら、%sる', async (_, isResumed) => {
      if (isResumed) await inspect()
      const credentials = credentialsOf()
      const login = logins.open({ owner: 'a', url: server.origin, actions, credentials })!
      const stopping = new AbortController()
      const outcome = await runFlow(flowWith(server.origin, { 値: 'p' }, actions), {
        credentials,
        login: {
          ...login,
          finish(...args) {
            const finishing = login.finish(...args)
            stopping.abort()
            return finishing
          },
        },
        stepTimeoutMs: 1500,
        signal: stopping.signal,
      })
      expect(outcome).toEqual({ status: 'stopped' })
      expect((await inspect()).resumed).toBe(isResumed ? 0 : 2)
      expect(loginCount).toBe(isResumed ? 2 : 1)
    })

    it.each([
      ['中止し', true],
      ['成功し', false],
    ])('ログインしたあとに別の処理もログインしていたら、%sても上書きしない', async (_, stops) => {
      const credentials = credentialsOf()
      const login = logins.open({ owner: 'a', url: server.origin, actions, credentials })!
      const stopping = new AbortController()
      const { status } = await runFlow(flowWith(server.origin, { 値: 'p' }, actions), {
        credentials,
        login: {
          ...login,
          async checkpoint(page) {
            await login.checkpoint(page)
            await inspect()
            if (stops) stopping.abort()
          },
        },
        stepTimeoutMs: 1500,
        signal: stopping.signal,
      })
      expect(status).toBe(stops ? 'stopped' : 'succeeded')
      expect(await inspect()).toMatchObject({ resumed: 2 })
      expect(loginCount).toBe(2)
    })

    it('ログインを覚え直したあとは、ブラウザーを閉じる間の中止を受け付けない', async () => {
      await inspect()
      const credentials = credentialsOf()
      const login = logins.open({ owner: 'a', url: server.origin, actions, credentials })!
      const runs = createRuns(createRecords(await temporaryDir()), { stepTimeoutMs: 1500 })
      const accepted = Promise.withResolvers<boolean>()
      const definition = flowWith(server.origin, { 値: 'p' }, actions)
      const { status } = await runs.run({ id: 'a', definition }, credentials, 'first', {
        ...login,
        async finish(...args) {
          await login.finish(...args)
          setTimeout(() => accepted.resolve(runs.stop('first')))
        },
      })
      expect([await accepted.promise, status]).toEqual([false, 'succeeded'])
      expect((await inspect()).resumed).toBe(2)
    })

    it('失敗の後始末をしている間に中止したら、やり直さず、ログも消さない', async () => {
      await inspect()
      const credentials = credentialsOf()
      const request = { owner: 'a', url: server.origin, actions: retrying, credentials }
      const login = logins.open(request)!
      const stopping = new AbortController()
      let restarts = 0
      const outcome = await runFlow(flowWith(server.origin, { 値: '#missing' }, retrying), {
        credentials,
        login: {
          ...login,
          finish(...args) {
            stopping.abort()
            return login.finish(...args)
          },
        },
        stepTimeoutMs: 500,
        signal: stopping.signal,
        onRestart: () => restarts++,
      })
      expect(outcome).toEqual({ status: 'stopped' })
      expect([restarts, loginCount]).toEqual([0, 1])
      expect(logins.has('a')).toBe(false)
    })

    it('ログインから始めた失敗は繰り返さず、やり直しも 1 回で止める', async () => {
      expect((await run(retrying, '#missing')).outcome.status).toBe('failed')
      expect(loginCount).toBe(1)
      const { outcome, steps } = await run(retrying, '#missing')
      expect(outcome.status).toBe('failed')
      expect(steps).toEqual([0, 1, 2, 3, 0, 1, 2, 3])
      expect(loginCount).toBe(2)
    })
  })

  it('時間がたつか、忘れるように頼まれたら使わない', async () => {
    await inspect()
    expect(logins.has('a')).toBe(true)
    logins.forget('a')
    expect(logins.has('a')).toBe(false)
    expect(await inspect()).toMatchObject({ resumed: 0 })
    logins = createLogins(1)
    await inspect()
    await Bun.sleep(20)
    expect(await inspect()).toMatchObject({ resumed: 0 })
  })

  it('画面からの実行だけで使い、指定のない実行（MCP）では毎回ログインする', async () => {
    const dir = await temporaryDir()
    const service = createService({
      flowsDir: join(dir, 'flows'),
      dataDir: join(dir, 'data'),
      keysDir: join(dir, 'keys'),
      stepTimeoutMs: 1500,
    })
    const { origin } = server
    await service.credentials.save('a', { origin, name: 'ID', value: userId })
    const flow = { id: 'a', definition: flowWith(origin, { 値: 'p' }, actions) }
    const counts: number[] = []
    for (const reusesLogin of [true, true, false]) {
      await service.startRun(flow, { reusesLogin })
      while (service.runs.current()) await Bun.sleep(20)
      expect((await service.records.read('a')).lastRun?.status).toBe('succeeded')
      counts.push(loginCount)
    }
    expect(counts).toEqual([1, 1, 2])
  })

  it('確かめている間に別の処理が保存していたら、中止しても古い状態で上書きしない', async () => {
    await inspect()
    const request = { owner: 'a', url: server.origin, actions, credentials: credentialsOf() }
    const browser = await openBrowser()
    const older = logins.open(request)!
    const { page } = (await older.resume(browser, 1500))!
    await older.checkpoint(page)
    rotates = true
    await inspect()
    older.keepCheckpoint()
    await browser.close()
    expect(await inspect()).toMatchObject({ resumed: 2 })
    expect(loginCount).toBe(1)
  })

  it('ログインの終わりは 1 つだけ受け付ける', () => {
    expect(readActions(actions)).toEqual(actions)
    expect(readActions([actions[1], actions[1]])).toBeNull()
    const retrying = { ...actions[1], retriesLogin: true }
    expect(readActions([retrying])).toEqual([retrying] as PageAction[])
    expect(readActions([{ ...retrying, endsLogin: false }])?.[0]).not.toHaveProperty('retriesLogin')
  })
})
