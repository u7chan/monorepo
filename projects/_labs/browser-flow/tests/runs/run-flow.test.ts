import { afterEach, describe, expect, it } from 'bun:test'
import { parseFlow } from '../../src/server/flows/definition'
import { readNumber, runFlow } from '../../src/server/runs/run-flow'
import {
  demoFlowSource,
  demoSecrets,
  flowWithSteps,
  serve,
  serveDemoSite,
  servePage,
} from '../helpers'

const servers: { stop: () => unknown }[] = []
const options = { secrets: demoSecrets, stepTimeoutMs: 1500 }

function started<T extends { stop: () => unknown }>(server: T): T {
  servers.push(server)
  return server
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()))
})

describe('runFlow', () => {
  it('ログインして MyPage の値を取得する', async () => {
    const { origin } = started(serveDemoSite())
    const steps: number[] = []
    const outcome = await runFlow(parseFlow(await demoFlowSource('mypage', origin)), {
      ...options,
      onStep: (index) => steps.push(index),
    })
    expect(outcome).toEqual({
      status: 'succeeded',
      values: { 会員ランク: 'ゴールド', ポイント: 12480 },
    })
    expect(steps).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('ログインに失敗すると MyPage を待つステップで止まり、画面を残す', async () => {
    const { origin } = started(serveDemoSite())
    const steps: number[] = []
    const outcome = await runFlow(parseFlow(await demoFlowSource('login-failure', origin)), {
      ...options,
      onStep: (index) => steps.push(index),
    })
    if (outcome.status !== 'failed') throw new Error('失敗するはず')
    expect(steps.at(-1)).toBe(4)
    expect(outcome.error).toBe('時間内に終わりませんでした')
    expect(outcome.screenshot?.length).toBeGreaterThan(0)
  })

  it('別のサイトに移されたらシークレットを入力しない', async () => {
    const other = started(
      servePage('<label>ID <input oninput="document.title=this.value"></label>'),
    )
    const { origin } = started(
      servePage(`<script>location.href = ${JSON.stringify(other.origin)}</script>`),
    )
    const flow = flowWithSteps(
      origin,
      '  - goto: /\n  - fill: { label: ID, secret: DEMO_PASSWORD }',
    )
    expect(await runFlow(flow, options)).toMatchObject({
      status: 'failed',
      error: 'baseUrl と違うサイトに移動したため、入力を中止しました',
    })
  })

  it('入力できるのを待つ間に別のサイトへ移されても、シークレットを入力しない', async () => {
    const requests: string[] = []
    const other = started(
      serve((request) => {
        requests.push(new URL(request.url).pathname)
        return new Response('<label>ID <input oninput="fetch(`/typed`)"></label>', {
          headers: { 'Content-Type': 'text/html' },
        })
      }),
    )
    const { origin } = started(
      servePage(
        `<label>ID <input disabled></label>
        <script>setTimeout(() => { location.href = ${JSON.stringify(other.origin)} }, 400)</script>`,
      ),
    )
    const flow = flowWithSteps(
      origin,
      '  - goto: /\n  - fill: { label: ID, secret: DEMO_PASSWORD }',
    )
    expect(await runFlow(flow, options)).toMatchObject({
      status: 'failed',
      error: '操作の途中でページが切り替わりました',
    })
    expect(requests).toContain('/')
    expect(requests).not.toContain('/typed')
  })

  it('遅れて有効になる入力欄には、有効になってから入力する', async () => {
    const { origin } = started(
      servePage(
        `<label>ID <input disabled oninput="document.querySelector('p').textContent = '入力済み'"></label>
        <p>未入力</p>
        <script>setTimeout(() => { document.querySelector('input').disabled = false }, 300)</script>`,
      ),
    )
    const flow = flowWithSteps(
      origin,
      '  - goto: /\n  - fill: { label: ID, secret: DEMO_ID }\n  - extract: { 状態: { css: p } }',
    )
    expect(await runFlow(flow, options)).toMatchObject({ values: { 状態: '入力済み' } })
  })

  it.each(['/mypage?tab=points', '/マイページ', '/my page'])(
    'waitForUrl は %s に着いたら次へ進む',
    async (path) => {
      const { origin } = started(servePage('<p>着いた</p>'))
      const flow = flowWithSteps(origin, `  - goto: ${path}\n  - waitForUrl: ${path}`)
      expect(await runFlow(flow, options)).toMatchObject({ status: 'succeeded' })
    },
  )

  it('フローに書いた値を入力し、取得した文字列の中でも伏せない', async () => {
    const { origin } = started(
      servePage(
        `<label>検索 <input oninput="document.querySelector('p').textContent = this.value"></label>
        <p></p>`,
      ),
    )
    const flow = flowWithSteps(
      origin,
      '  - goto: /\n  - fill: { label: 検索, value: トマト }\n  - extract: { 結果: { css: p } }',
    )
    expect(await runFlow(flow, options)).toEqual({
      status: 'succeeded',
      values: { 結果: 'トマト' },
    })
  })

  describe('操作のあとに書き換わる値', () => {
    const load = (delayMs = 0) =>
      `setTimeout(async () => {
        document.querySelector('p').textContent = await (await fetch('/data')).text()
      }, ${delayMs})`

    function serveLateData(body: string, responseMs: number) {
      return started(
        serve(async (request) => {
          if (new URL(request.url).pathname !== '/data')
            return new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
          await Bun.sleep(responseMs)
          return new Response('更新後')
        }),
      )
    }

    it.each([
      [
        '読み込みが落ち着いてから押した',
        `<p>更新前</p><button hidden onclick="${load()}">更新</button>
        <script>setTimeout(() => { document.querySelector('button').hidden = false }, 1000)</script>`,
        'click: { role: button, name: 更新 }',
      ],
      [
        '入力の少しあとに通信が始まる',
        `<p>更新前</p><label>検索 <input disabled oninput="${load(300)}"></label>
        <script>setTimeout(() => { document.querySelector('input').disabled = false }, 1000)</script>`,
        'fill: { label: 検索, value: トマト }',
      ],
    ])('%s場合も、通信が終わってから取得する', async (_, body, step) => {
      const { origin } = serveLateData(body, 700)
      const flow = flowWithSteps(
        origin,
        `  - goto: /\n  - ${step}\n  - extract: { 値: { css: p } }`,
      )
      expect(await runFlow(flow, options)).toMatchObject({ values: { 値: '更新後' } })
    })

    it('通信が続くページでは、待つのを打ち切って取得し、ログに残す', async () => {
      const { origin } = serveLateData(`<p>表示中</p><script>${load()}</script>`, 8000)
      const flow = flowWithSteps(origin, '  - goto: /\n  - extract: { 値: { css: p } }')
      const details: string[] = []
      const outcome = await runFlow(flow, { ...options, onDetail: (text) => details.push(text) })
      expect(outcome).toMatchObject({ values: { 値: '表示中' } })
      expect(details).toContain('通信が終わる前に取得しました（古い値かもしれません）')
    })
  })

  it('入力したシークレットが取得した文字列に含まれていれば伏せる', async () => {
    const { origin } = started(servePage('<label>ID <input></label><p>demo-user さん</p>'))
    const flow = flowWithSteps(
      origin,
      '  - goto: /\n  - fill: { label: ID, secret: DEMO_ID }\n  - extract: { 名前: { css: p } }',
    )
    expect(await runFlow(flow, options)).toEqual({
      status: 'succeeded',
      values: { 名前: '*** さん' },
    })
  })

  it.each([
    ['要素が複数ある', '<p>1</p><p>2</p>', '条件に合う要素が複数あります'],
    ['数値がない', '<p>なし</p>', '「値」を数値として読めません: なし'],
  ])('%sと失敗の理由を示す', async (_, body, error) => {
    const { origin } = started(servePage(body))
    const flow = flowWithSteps(origin, '  - goto: /\n  - extract: { 値: { css: p, type: number } }')
    expect(await runFlow(flow, options)).toMatchObject({ status: 'failed', error })
  })
})

describe('readNumber', () => {
  it.each([
    ['12,480 pt', 12480],
    ['¥-1,200.5', -1200.5],
    ['１２３', 123],
    ['0', 0],
    ['−500 円', -500],
    ['-¥1,200', -1200],
    ['▲1,200', null],
    ['△ 300', null],
    ['- 500', null],
    ['-¥ 1,200', null],
    ['▲¥ 1,200', null],
    ['-€5', null],
    ['¥ 1,200', 1200],
    ['2026-12-23', null],
    ['なし', null],
  ])('%s を %p と読む', (text, value) => {
    expect(readNumber(text)).toBe(value)
  })
})
