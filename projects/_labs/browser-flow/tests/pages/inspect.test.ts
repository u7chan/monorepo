import { afterEach, describe, expect, it } from 'bun:test'
import { inspectPage } from '../../src/server/pages/inspect'
import { runFlow } from '../../src/server/runs/run-flow'
import { flowWithSteps, serve, serveDemoSite, servePage } from '../helpers'

const servers: { stop: () => unknown }[] = []

function started<T extends { stop: () => unknown }>(server: T): T {
  servers.push(server)
  return server
}

async function textsOf(body: string) {
  const { origin } = started(servePage(body))
  return (await inspectPage(origin, 1500)).texts
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()))
})

describe('inspectPage', () => {
  it('写真の大きさとタイトルを返し、見つけた場所からそのまま同じ文字を取得できる', async () => {
    const { origin } = started(serveDemoSite())
    const view = await inspectPage(`${origin}/prices`, 1500)
    expect(view).toMatchObject({ title: 'ダミー会員サイト', width: 1280, cropped: false })
    expect(Buffer.from(view.image, 'base64').subarray(0, 2).toString('hex')).toBe('ffd8')
    expect(view.texts.map(({ text }) => text)).toContain('198円')
    const fields = view.texts.map(({ css }, index) => `      v${index}: { css: '${css}' }`)
    const flow = flowWithSteps(origin, `  - goto: /prices\n  - extract:\n${fields.join('\n')}`)
    expect(await runFlow(flow, { secrets: {}, stepTimeoutMs: 1500 })).toEqual({
      status: 'succeeded',
      values: Object.fromEntries(view.texts.map(({ text }, index) => [`v${index}`, text])),
    })
  })

  it.each([
    ['ID', '<p id="total">1</p><p>2</p>', '#total'],
    ['クラス', '<p class="total">1</p><p>2</p>', 'p.total'],
    [
      '自動生成らしい名前を避けた位置',
      '<p id="r1" class="css-1a2b">1</p><p>2</p>',
      'body > p:nth-of-type(1)',
    ],
  ])('%sで場所を表す', async (_, body, css) => {
    expect((await textsOf(body))[0]).toMatchObject({ text: '1', css })
  })

  it('見えない文字と画面の外の文字を除く', async () => {
    const texts = await textsOf(
      `<p>見える</p><p hidden>隠れている</p><p style="opacity:0">透明</p>
      <p style="position:absolute;left:3000px">外</p><script>1</script>`,
    )
    expect(texts.map(({ text }) => text)).toEqual(['見える'])
  })

  it('あとから表示される文字も拾う', async () => {
    const texts = await textsOf(
      `<script>fetch('/').then(() => { document.body.innerHTML = '<p>届いた</p>' })</script>`,
    )
    expect(texts.map(({ text }) => text)).toEqual(['届いた'])
  })

  it('長いページは上の部分だけを返す', async () => {
    const { origin } = started(servePage('<p>上</p><div style="height:9000px"></div><p>下</p>'))
    const view = await inspectPage(origin, 1500)
    expect(view).toMatchObject({ height: 6000, cropped: true })
    expect(view.texts.map(({ text }) => text)).toEqual(['上'])
  })

  it('エラーのページは失敗にする', async () => {
    const { origin } = started(serve(() => new Response('なし', { status: 404 })))
    await expect(inspectPage(origin, 1500)).rejects.toThrow('ページが 404 を返しました')
  })
})
