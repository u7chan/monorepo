import { afterEach, describe, expect, it } from 'bun:test'
import { parseFlow } from '../../src/server/flows/definition'
import { readNumber, runFlow } from '../../src/server/runs/run-flow'
import { demoFlowSource, demoSecrets, flowWithSteps, serveDemoSite, servePage } from '../helpers'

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
    ['2026-12-23', null],
    ['なし', null],
  ])('%s を %p と読む', (text, value) => {
    expect(readNumber(text)).toBe(value)
  })
})
