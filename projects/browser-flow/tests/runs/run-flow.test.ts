import { afterEach, describe, expect, it } from 'bun:test'
import { parseFlow } from '../../src/server/flows/definition'
import { openBrowser, openPage } from '../../src/server/browser'
import { readNumber, runFlow } from '../../src/server/runs/run-flow'
import type { TakenShot } from '../../src/server/runs/shots'
import {
  colorAt,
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

function serveTypedPage() {
  const requests: string[] = []
  const other = started(
    serve((request) => {
      requests.push(new URL(request.url).pathname)
      return new Response('<label>ID <input oninput="fetch(`/typed`)"></label>', {
        headers: { 'Content-Type': 'text/html' },
      })
    }),
  )
  return { other, requests }
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()))
})

describe('一覧の取得', () => {
  const listFlow = (origin: string, field: string) =>
    flowWithSteps(origin, `  - goto: /\n  - extract:\n      一覧: ${field}`)
  const run = async (body: string, field: string, secrets = {}) => {
    const { origin } = started(servePage(body))
    return runFlow(listFlow(origin, field), { secrets, stepTimeoutMs: 1000 })
  }

  it('文字の配列と、ない項目を null にしたオブジェクトの配列を返す', async () => {
    const { origin } = started(serveDemoSite())
    const taken: TakenShot[] = []
    const outcome = await runFlow(parseFlow(await demoFlowSource('news', origin)), {
      ...options,
      onShot: (_, shot) => taken.push(shot),
    })
    if (outcome.status !== 'succeeded') throw new Error(outcome.error)
    expect(outcome.values.topics).toHaveLength(6)
    expect(outcome.values.topics).toContain('市営バスが新しい路線を試験運行')
    expect(outcome.values.articles).toEqual([
      {
        title: '自転車の駐輪場、アプリで空きを確認',
        source: 'ダミー新聞',
        comments: 1204,
        tags: ['交通', 'アプリ'],
      },
      {
        title: '地元の野菜を使った給食が人気',
        source: '架空タイムズ',
        comments: null,
        tags: ['食', '学校', '地域'],
      },
      { title: '川沿いの遊歩道に新しいベンチ', source: '見本ニュース', comments: 38, tags: [] },
    ])
    const { marks, hiddenKeys } = taken.at(-1)!
    const countOf = (...key: string[]) =>
      marks.filter((mark) => mark.key?.join() === key.join()).length
    expect(countOf('topics')).toBe(6)
    expect(countOf('articles')).toBe(3)
    expect(countOf('articles', 'title')).toBe(3)
    expect(countOf('articles', 'comments')).toBe(2)
    expect(countOf('articles', 'tags')).toBe(5)
    expect(hiddenKeys).toEqual([])
  })

  it('limit より少なければ、あるだけ返す', async () => {
    const field = '{ list: { css: li }, limit: 5, value: { css: ":scope" } }'
    expect(await run('<li>a</li><li>b</li>', field)).toMatchObject({ values: { 一覧: ['a', 'b'] } })
  })

  it.each([
    ['行がない', '<p>a</p>', '「一覧」の行が見つかりません'],
    ['どの行にも項目がない', '<li>a</li><li>b</li>', 'どの行にも見つかりません'],
    ['1 つの行に複数ある', '<li><b>a</b><b>b</b></li>', '1 つの行に複数あります'],
  ])('%sと失敗する', async (_, body, error) => {
    const outcome = await run(body, '{ list: { css: li }, value: { css: b } }')
    expect(outcome).toMatchObject({ status: 'failed', error: expect.stringContaining(error) })
  })

  it('配列とオブジェクトの中のシークレットも伏せる', async () => {
    const { origin } = started(servePage('<input aria-label="ID"><li><b>秘密の値</b> です</li>'))
    const flow = flowWithSteps(
      origin,
      `  - goto: /
  - fill: { label: ID, secret: WORD }
  - extract:
      a: { list: { css: li }, value: { css: ":scope" } }
      b: { list: { css: li }, fields: { c: { css: b }, d: { css: b, many: true } } }`,
    )
    const details: string[] = []
    const outcome = await runFlow(flow, {
      secrets: { WORD: '秘密の値' },
      stepTimeoutMs: 1000,
      onDetail: (text) => details.push(text),
    })
    expect(outcome).toMatchObject({ values: { a: ['*** です'], b: [{ c: '***', d: ['***'] }] } })
    expect(details.join()).not.toContain('秘密の値')
  })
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
    const { other, requests } = serveTypedPage()
    const { origin } = started(
      servePage(`<script>location.href = ${JSON.stringify(other.origin)}</script>`),
    )
    const flow = flowWithSteps(
      origin,
      '  - goto: /\n  - fill: { label: ID, secret: DEMO_PASSWORD }',
    )
    expect(await runFlow(flow, options)).toMatchObject({
      status: 'failed',
      error: '最初の URL と違うサイトに移動したため、入力を中止しました',
    })
    expect(requests).toContain('/')
    expect(requests).not.toContain('/typed')
  })

  it('入力できるのを待つ間に別のサイトへ移されても、シークレットを入力しない', async () => {
    const { other, requests } = serveTypedPage()
    const { origin } = started(
      servePage(
        `<label>ID <input disabled></label>
        <script>setTimeout(() => { location.href = ${JSON.stringify(other.origin)} }, 1200)</script>`,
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
          const { pathname } = new URL(request.url)
          if (pathname === '/events')
            return new Response(new ReadableStream({ start: (c) => c.enqueue(': open\n\n') }), {
              headers: { 'Content-Type': 'text/event-stream' },
            })
          if (pathname !== '/data')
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
      [
        '遅れて URL が変わり、そのあとに通信が始まる',
        `<p>更新前</p><button onclick="setTimeout(() => {
          history.pushState(null, '', '/n'); ${load(100)}
        }, 800)">更新</button>`,
        'click: { role: button, name: 更新 }\n  - waitForUrl: /n',
      ],
    ])('%s場合も、通信が終わってから取得する', async (_, body, step) => {
      const { origin } = serveLateData(body, 700)
      const flow = flowWithSteps(
        origin,
        `  - goto: /\n  - ${step}\n  - extract: { 値: { css: p } }`,
      )
      expect(await runFlow(flow, options)).toMatchObject({ values: { 値: '更新後' } })
    })

    it('続けて押すときは、書き換わったあとのボタンを押す', async () => {
      const next = `<button onclick="document.querySelector('p').textContent = `
      const { origin } = serveLateData(
        `<p>更新前</p><button onclick="fetch('/data').then(() => {
          document.querySelector('div').innerHTML = document.querySelector('template').innerHTML
        })">検索</button>
        <div>${next}'古い詳細'">詳細</button></div>
        <template>${next}'新しい詳細'">詳細</button></template>`,
        300,
      )
      const flow = flowWithSteps(
        origin,
        `  - goto: /
  - click: { role: button, name: 検索 }
  - click: { role: button, name: 詳細 }
  - extract: { 値: { css: p } }`,
      )
      expect(await runFlow(flow, options)).toMatchObject({ values: { 値: '新しい詳細' } })
    })

    it('サーバーからの通知を受け続けるページでは、通知の接続が終わるのを待たない', async () => {
      const { origin } = serveLateData(
        `<p>更新前</p><button onclick="${load()}">更新</button>
        <script>new EventSource('/events')</script>`,
        700,
      )
      const flow = flowWithSteps(
        origin,
        '  - goto: /\n  - click: { role: button, name: 更新 }\n  - extract: { 値: { css: p } }',
      )
      const details: string[] = []
      const outcome = await runFlow(flow, { ...options, onDetail: (text) => details.push(text) })
      expect(outcome).toMatchObject({ values: { 値: '更新後' } })
      expect(details).not.toContain('通信が終わる前に進みました（古い内容かもしれません）')
    })

    it('通信が続くページでは、待つのを打ち切って取得し、ログに残す', async () => {
      const { origin } = serveLateData(`<p>表示中</p><script>${load()}</script>`, 8000)
      const flow = flowWithSteps(origin, '  - goto: /\n  - extract: { 値: { css: p } }')
      const details: string[] = []
      const outcome = await runFlow(flow, { ...options, onDetail: (text) => details.push(text) })
      expect(outcome).toMatchObject({ values: { 値: '表示中' } })
      expect(details).toContain('通信が終わる前に進みました（古い内容かもしれません）')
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
    ['そのまま出た', '12345678', '会員番号 12345678'],
    ['桁区切りの付いた', '12345678', '12,345,678'],
    ['先頭が 0 の', '00123456', '00123456'],
    ['全角で出た', '12345678', '１２３４５６７８'],
  ])(
    '%s数字のシークレットは、数値として取得せず、実行ログにも残さない',
    async (_, secret, shown) => {
      const { origin } = started(servePage(`<label>ID <input></label><p>${shown}</p>`))
      const flow = flowWithSteps(
        origin,
        '  - goto: /\n  - fill: { label: ID, secret: DEMO_ID }\n  - extract: { 番号: { css: p, type: number } }',
      )
      const details: string[] = []
      const outcome = await runFlow(flow, {
        ...options,
        secrets: { DEMO_ID: secret },
        onDetail: (text) => details.push(text),
      })
      expect(details.slice(1)).toEqual(['「番号」を探す場所: p', '***'])
      expect(outcome).toMatchObject({
        status: 'failed',
        error: '「番号」にシークレットが含まれるため、数値として取得しません',
      })
    },
  )

  it('全角で出た数字のシークレットを、取得した文字列と失敗時の画像で伏せる', async () => {
    const { origin } = started(
      servePage(`<body style="margin: 0"><p style="margin: 0; height: 100px; background: #f00">
        １２３４５６７８</p><label>ID <input></label>`),
    )
    const steps = '  - goto: /\n  - fill: { label: ID, secret: DEMO_ID }\n  - extract: { 番号: '
    const secrets = { DEMO_ID: '12345678' }
    const text = flowWithSteps(origin, `${steps}{ css: p } }`)
    expect(await runFlow(text, { ...options, secrets })).toMatchObject({ values: { 番号: '***' } })
    const number = flowWithSteps(origin, `${steps}{ css: p, type: number } }`)
    const outcome = await runFlow(number, { ...options, secrets })
    if (outcome.status !== 'failed') throw new Error('失敗するはずの取得が成功しました')
    const browser = await openBrowser()
    const page = await openPage(browser, 5000)
    const image = Buffer.from(outcome.screenshot!).toString('base64')
    const color = await page.evaluate(colorAt, { image, x: 600, y: 50 })
    await browser.close()
    expect(color).toEqual([255, 0, 255])
  })

  it.each([
    ['タグで分かれた', '<p><b>demo</b><b>-user</b></p>'],
    ['属性にもあり、タグで分かれた', '<p title="demo-user"><b>demo</b><b>-user</b></p>'],
  ])('%sシークレットを、実行ログに残さない', async (_, body) => {
    const { origin } = started(servePage(`<label>ID <input></label>${body}`))
    const flow = flowWithSteps(
      origin,
      '  - goto: /\n  - fill: { label: ID, secret: DEMO_ID }\n  - extract: { 名前: { css: p } }',
    )
    const details: string[] = []
    const outcome = await runFlow(flow, { ...options, onDetail: (text) => details.push(text) })
    expect(outcome).toMatchObject({ values: { 名前: '***' } })
    expect(details.at(-1)).toBe('***')
  })

  it('隠れた部分でタグに分かれたシークレットも、実行ログに残さない', async () => {
    const { origin } = started(
      servePage('<label>ID <input></label><p>表示<i hidden><b>demo</b><b>-user</b></i></p>'),
    )
    const flow = flowWithSteps(
      origin,
      '  - goto: /\n  - fill: { label: ID, secret: DEMO_ID }\n  - extract: { 名前: { css: p } }',
    )
    const details: string[] = []
    const outcome = await runFlow(flow, { ...options, onDetail: (text) => details.push(text) })
    expect(outcome).toMatchObject({ values: { 名前: '表示' } })
    expect(details.at(-1)).toBe('***')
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

describe('手順ごとの画面', () => {
  async function takeShots(origin: string, steps: string) {
    const shots = new Map<number, TakenShot>()
    const outcome = await runFlow(flowWithSteps(origin, steps), {
      ...options,
      onShot: (index, shot) => shots.set(index, shot),
    })
    return { outcome, shots }
  }

  async function colorsIn({ image }: TakenShot, places: { x: number; y: number }[]) {
    const browser = await openBrowser()
    const page = await openPage(browser, 5000)
    const encoded = Buffer.from(image).toString('base64')
    const colors = await Promise.all(
      places.map((place) => page.evaluate(colorAt, { image: encoded, ...place })),
    )
    await browser.close()
    return colors
  }

  it('操作は直前、値は取り出したあとの画面を撮り、画面の外にある場所まで動かして印を付ける', async () => {
    const { origin } = started(
      servePage(`<body style="margin: 0; background: #f00">
        <button onclick="document.body.style.background = '#00f'">変える</button>
        <p style="margin: 3000px 0">値</p>`),
    )
    const { outcome, shots } = await takeShots(
      origin,
      '  - goto: /\n  - click: { text: 変える }\n  - extract: { 値: { css: p } }',
    )
    expect(outcome.status).toBe('succeeded')
    expect([...shots.keys()]).toEqual([0, 1, 2])
    const place = [{ x: 1000, y: 100 }]
    expect(await colorsIn(shots.get(1)!, place)).toEqual([[255, 0, 0]])
    expect(await colorsIn(shots.get(2)!, place)).toEqual([[0, 0, 255]])
    expect([0, 1, 2].map((index) => shots.get(index)!.marks.length)).toEqual([0, 1, 1])
  })

  it('写真に写らなかったキーを残し、操作の印にはキーを付けない', async () => {
    const { origin } = started(
      servePage(`<button>押す</button><h1>見出し</h1>
        <ul><li><b>a</b><i style="position: absolute; top: 5000px">b</i></li></ul>
        <p style="margin-top: 3000px">下</p>`),
    )
    const { outcome, shots } = await takeShots(
      origin,
      `  - goto: /
  - click: { text: 押す }
  - extract:
      上: { css: h1 }
      下: { css: p }
      一覧: { list: { css: li }, fields: { 行: { css: ":scope" }, 中: { css: b }, 外: { css: i } } }`,
    )
    expect(outcome.status).toBe('succeeded')
    expect(shots.get(1)).not.toHaveProperty('hiddenKeys')
    expect(shots.get(1)!.marks[0]).not.toHaveProperty('key')
    expect(shots.get(2)!.marks.map(({ key }) => key)).toEqual([
      ['上'],
      ['一覧'],
      ['一覧', '行'],
      ['一覧', '中'],
    ])
    expect(shots.get(2)!.hiddenKeys).toEqual([['下'], ['一覧', '外']])
  })

  it.each([
    ['値が写れば、行ではなく値にキーを付ける', '', 'b', [undefined, ['一覧']], []],
    [
      '行だけが写れば、値のキーは写っていないことにする',
      'position: absolute; top: 5000px',
      'b',
      [undefined],
      [['一覧']],
    ],
    ['行そのものが値なら、行にキーを付ける', '', ':scope', [['一覧']], []],
  ])('項目名のない一覧: %s', async (_, style, css, keys, hiddenKeys) => {
    const { origin } = started(servePage(`<ul><li>行 <b style="${style}">値</b></li></ul>`))
    const { shots } = await takeShots(
      origin,
      `  - goto: /\n  - extract: { 一覧: { list: { css: li }, value: { css: "${css}" } } }`,
    )
    expect(shots.get(1)!.marks.map(({ key }) => key)).toEqual(keys)
    expect(shots.get(1)!.hiddenKeys).toEqual(hiddenKeys)
  })

  it('ページに出たシークレットを塗りつぶす', async () => {
    const { origin } = started(
      servePage(`<body style="margin: 0"><p style="margin: 0; height: 100px; background: #f00">
        demo-user</p><label>ID <input></label><b>値</b>`),
    )
    const { shots } = await takeShots(
      origin,
      '  - goto: /\n  - fill: { label: ID, secret: DEMO_ID }\n  - extract: { 値: { css: b } }',
    )
    expect(await colorsIn(shots.get(2)!, [{ x: 600, y: 50 }])).not.toEqual([[255, 0, 0]])
  })

  it('失敗したときは、止まった手順までの画面を残す', async () => {
    const { origin } = started(servePage('<p>1</p>'))
    const { outcome, shots } = await takeShots(
      origin,
      '  - goto: /\n  - click: { text: ない }\n  - extract: { 値: { css: p } }',
    )
    expect(outcome.status).toBe('failed')
    expect([...shots.keys()]).toEqual([0, 1])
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
