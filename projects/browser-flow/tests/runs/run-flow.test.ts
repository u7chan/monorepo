import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { openBrowser, openPage } from '../../src/server/browser'
import { runFlow } from '../../src/server/runs/run-flow'
import type { TakenShot } from '../../src/server/runs/shots'
import type { PageAction, PageField, PageList, StepDetail } from '../../src/shared/types'
import { demoCredentials } from '../../demo/accounts'
import {
  click,
  colorAt,
  demoFlow,
  fillSecret,
  flowWith,
  serve,
  serveDemoSite,
  servePage,
  type,
} from '../helpers'

const servers: { stop: () => unknown }[] = []
const credentials = new Map(Object.entries(demoCredentials['demo-mypage']))
const options = { credentials, stepTimeoutMs: 1500 }

const listOf = (name: string, list: Partial<PageList>): PageField => ({
  name,
  css: 'li',
  list: { limit: null, cells: [], ...list },
})
const plainList = (css: string, limit: number | null = null) =>
  listOf('一覧', { limit, cells: [{ name: '', css }], plain: true })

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

describe('中止', () => {
  it.each(['応答を待つ間', '通信が落ち着くのを待つ間', '最初の手順の前'])(
    '%sでもすぐに止まり、次の操作をしない',
    async (moment) => {
      const requests: string[] = []
      const { origin } = started(
        serve(async (request) => {
          const { pathname } = new URL(request.url)
          requests.push(pathname)
          if (pathname === '/slow') await Bun.sleep(5000)
          return new Response(
            '<button onclick="fetch(`/slow`)">検索</button><button onclick="fetch(`/buy`)">購入</button>',
            { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
          )
        }),
      )
      const isWaiting = moment === '応答を待つ間'
      const first: PageAction = isWaiting ? { kind: 'goto', url: `${origin}/slow` } : click('検索')
      const stopping = new AbortController()
      if (moment === '最初の手順の前') stopping.abort()
      const steps: number[] = []
      const running = runFlow(flowWith(origin, { 値: 'button' }, [first, click('購入')]), {
        stepTimeoutMs: 10_000,
        signal: stopping.signal,
        onStep: (index) => steps.push(index),
      })
      while (!stopping.signal.aborted && !requests.includes('/slow')) await Bun.sleep(10)
      const stoppedAt = performance.now()
      stopping.abort()
      expect(await running).toEqual({ status: 'stopped' })
      expect(performance.now() - stoppedAt).toBeLessThan(1500)
      const reached = steps.length
      await Bun.sleep(300)
      expect(steps).toHaveLength(reached)
      expect(requests).not.toContain('/buy')
    },
  )
})

describe('途中で URL を開く', () => {
  it('押して始まった通信を待ってから移り、移った先の値を返す', async () => {
    let isSaved = false
    const { origin } = started(
      serve(async (request) => {
        const { pathname } = new URL(request.url)
        if (pathname === '/save') {
          await Bun.sleep(300)
          isSaved = !request.signal.aborted
        }
        const body =
          pathname === '/result'
            ? `<p>${isSaved ? '保存済み' : '未保存'}</p>`
            : '<button onclick="fetch(`/save`)">保存</button>'
        return new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      }),
    )
    const taken: number[] = []
    const flow = flowWith(origin, { 状態: 'p' }, [
      click('保存'),
      { kind: 'goto', url: `${origin}/result` },
    ])
    const outcome = await runFlow(flow, {
      stepTimeoutMs: 1500,
      onShot: (index) => taken.push(index),
    })
    expect(outcome).toEqual({ status: 'succeeded', values: { 状態: '保存済み' } })
    expect(taken).toEqual([0, 1, 2, 3])
  })

  it('別のサイトを開いたあとは、シークレットを入力しない', async () => {
    const { origin } = started(servePage('<p>最初</p>'))
    const { other } = serveTypedPage()
    const flow = flowWith(origin, { a: 'p' }, [
      { kind: 'goto', url: other.origin },
      fillSecret('ID', 'id'),
    ])
    const outcome = await runFlow(flow, { ...options, credentials: new Map([['id', 'x']]) })
    expect(outcome).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('違うサイト'),
    })
  })
})

describe('画像の取得', () => {
  it('ログには、画像ごとの HTML と、その画像から取得した名前を残す', async () => {
    const { origin } = started(
      servePage(`<img id="a" src="/silver.png" srcset="/bronze.png 1x"><img id="b" src="/silver.png">
        <ul><li><picture><source srcset="/gold.png"><img src="/default.png"></picture></li></ul>`),
    )
    const details: StepDetail[] = []
    const list = plainList('img')
    const fields = [{ name: 'a', css: '#a' }, { name: 'b', css: '#b' }, list]
    await runFlow(flowWith(origin, fields), {
      ...options,
      onDetail: (detail) => details.push(detail),
    })
    const names = details.flatMap((detail) => (typeof detail === 'object' ? [detail.image] : []))
    expect(names).toEqual(['bronze', 'silver', 'gold'])
  })

  it('ファイル名を、拡張子とクエリーを除いて返す', async () => {
    const { origin } = started(
      servePage(`<img class="rank" src="/img/rank_gold.png?ver=1.70">
        <ul><li>A <img class="kind" src="/kind_dx.png"><img class="icon" src="/icon_ap.png?ver=1"><img class="icon" src="/icon_sssp.png"></li>
        <li>B <img class="kind" src="/kind_standard.png"></li></ul>`),
    )
    const cells = [
      { name: 'kind', css: 'img.kind' },
      { name: 'icons', css: 'img.icon', many: true as const },
    ]
    const flow = flowWith(origin, [{ name: 'rank', css: 'img.rank' }, listOf('songs', { cells })])
    expect(await runFlow(flow, options)).toEqual({
      status: 'succeeded',
      values: {
        rank: 'rank_gold',
        songs: [
          { kind: 'kind_dx', icons: ['icon_ap', 'icon_sssp'] },
          { kind: 'kind_standard', icons: [] },
        ],
      },
    })
  })
})

describe('一覧の取得', () => {
  const run = async (body: string, field: PageField) => {
    const { origin } = started(servePage(body))
    return runFlow(flowWith(origin, [field]), { stepTimeoutMs: 1000 })
  }

  it('文字の配列と、ない項目を null にしたオブジェクトの配列を返す', async () => {
    const { origin } = started(serveDemoSite())
    const taken: TakenShot[] = []
    const outcome = await runFlow(await demoFlow('demo-news', origin), {
      ...options,
      onShot: (_, shot) => taken.push(shot),
    })
    if (outcome.status !== 'succeeded') throw new Error(JSON.stringify(outcome))
    expect(outcome.values.topics).toHaveLength(6)
    expect(outcome.values.topics).toContain('市営バスが新しい路線を試験運行')
    expect(outcome.values.articles).toEqual([
      {
        title: '自転車の駐輪場、アプリで空きを確認',
        source: 'ダミー新聞',
        comments: '1,204件',
        tags: ['交通', 'アプリ'],
      },
      {
        title: '地元の野菜を使った給食が人気',
        source: '架空タイムズ',
        comments: null,
        tags: ['食', '学校', '地域'],
      },
      { title: '川沿いの遊歩道に新しいベンチ', source: '見本ニュース', comments: '38件', tags: [] },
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

  it('ログには、何件目のどの項目かを残し、要素がない項目も示す', async () => {
    const { origin } = started(servePage('<li><b>x</b><i>1</i><i>2</i></li><li><b>y</b></li>'))
    const field = listOf('a', {
      cells: [
        { name: 'title', css: 'b' },
        { name: 'tags', css: 'i', many: true },
      ],
    })
    const details: StepDetail[] = []
    await runFlow(flowWith(origin, [field]), {
      ...options,
      onDetail: (detail) => details.push(detail),
    })
    expect(details.filter((detail) => typeof detail === 'object')).toEqual([
      { key: 'title', row: 1, source: '<b>x</b>' },
      { key: 'tags', row: 1, source: '<i>1</i>' },
      { key: 'tags', row: 1, source: '<i>2</i>' },
      { key: 'title', row: 2, source: '<b>y</b>' },
      { key: 'tags', row: 2, source: null },
    ])
  })

  it('先頭と、項目の要素がない行を飛ばし、中身が空の行は残す', async () => {
    const { origin } = started(
      servePage(
        '<li><b>見出し</b></li><li>飾り</li><li><b></b></li><li>飾り</li><li><b>x</b></li><li><b>y</b></li>',
      ),
    )
    const field = listOf('a', {
      skip: 1,
      limit: 2,
      cells: [{ name: 'title', css: 'b', required: true }],
    })
    const details: StepDetail[] = []
    const taken: TakenShot[] = []
    const outcome = await runFlow(flowWith(origin, [field]), {
      stepTimeoutMs: 1000,
      onDetail: (detail) => details.push(detail),
      onShot: (_, shot) => taken.push(shot),
    })
    expect(outcome).toMatchObject({ values: { a: [{ title: '' }, { title: 'x' }] } })
    expect(details).toContain('「title」がない 2 行を飛ばします')
    expect(taken.at(-1)!.marks.filter(({ key }) => key?.join() === 'a')).toHaveLength(2)
  })

  it('件数の外の行は、中身を読まない', async () => {
    const body = `<li><b>a</b></li><li>飾り</li><li><b>c</b></li><script>
      Object.defineProperty(document.querySelectorAll('b')[1], 'outerHTML', { get() { throw new Error('読んだ') } })
    </script>`
    for (const required of [undefined, true] as const) {
      const cells = [{ name: 'x', css: 'b', required }]
      expect(await run(body, listOf('a', { limit: 1, cells }))).toMatchObject({
        values: { a: [{ x: 'a' }] },
      })
    }
  })

  it('全部の行を飛ばすと失敗する', async () => {
    const field = listOf('a', { skip: 2, cells: [{ name: 'b', css: ':scope' }] })
    expect(await run('<li>a</li><li>b</li>', field)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('1 件も残りません'),
    })
  })

  it('limit より少なければ、あるだけ返す', async () => {
    expect(await run('<li>a</li><li>b</li>', plainList(':scope', 5))).toMatchObject({
      values: { 一覧: ['a', 'b'] },
    })
  })

  it.each([
    ['行がない', '<p>a</p>', '「一覧」の行が見つかりません'],
    ['どの行にも項目がない', '<li>a</li><li>b</li>', 'どの行にも見つかりません'],
    ['1 つの行に複数ある', '<li><b>a</b><b>b</b></li>', '1 つの行に複数あります'],
  ])('%sと失敗する', async (_, body, error) => {
    const outcome = await run(body, plainList('b'))
    expect(outcome).toMatchObject({ status: 'failed', error: expect.stringContaining(error) })
  })

  it('配列とオブジェクトの中のシークレットも伏せる', async () => {
    const { origin } = started(servePage('<input aria-label="ID"><li><b>秘密の値</b> です</li>'))
    const flow = flowWith(
      origin,
      [
        listOf('a', { cells: [{ name: '', css: ':scope' }], plain: true }),
        listOf('b', {
          cells: [
            { name: 'c', css: 'b' },
            { name: 'd', css: 'b', many: true },
          ],
        }),
      ],
      [fillSecret('ID')],
    )
    const details: StepDetail[] = []
    const outcome = await runFlow(flow, {
      credentials: new Map([['ID', '秘密の値']]),
      stepTimeoutMs: 1000,
      onDetail: (detail) => details.push(detail),
    })
    expect(outcome).toMatchObject({ values: { a: ['*** です'], b: [{ c: '***', d: ['***'] }] } })
    expect(JSON.stringify(details)).not.toContain('秘密の値')
  })
})

describe('途中の取得', () => {
  const body =
    '<p>前</p><button onclick="document.querySelector(`p`).textContent = `後`">進む</button>'
  const take: PageAction = { kind: 'extract', fields: [{ name: '途中', css: 'p' }] }

  it('操作で画面が変わる前の値も、最後の値と一緒に返し、それぞれの画面に印を付ける', async () => {
    const { origin } = started(servePage(body))
    const taken = new Map<number, TakenShot>()
    const outcome = await runFlow(flowWith(origin, { 最後: 'p' }, [take, click('進む')]), {
      stepTimeoutMs: 1500,
      onShot: (index, shot) => taken.set(index, shot),
    })
    expect(outcome).toEqual({ status: 'succeeded', values: { 途中: '前', 最後: '後' } })
    expect([1, 3].map((index) => taken.get(index)?.marks[0]?.key)).toEqual([['途中'], ['最後']])
  })

  it('同じキーの値を 1 つのオブジェクトにまとめ、印のキーにも付ける', async () => {
    const { origin } = started(servePage(`${body}<ul><li>行</li></ul>`))
    const taken = new Map<number, TakenShot>()
    const flow = flowWith(
      origin,
      [{ name: '最後', css: 'p' }, plainList(':scope')],
      [{ ...take, group: 'user' }, click('進む')],
    )
    const outcome = await runFlow(
      { ...flow, group: 'user' },
      { ...options, onShot: (index, shot) => taken.set(index, shot) },
    )
    expect(outcome).toEqual({
      status: 'succeeded',
      values: { user: { 途中: '前', 最後: '後', 一覧: ['行'] } },
    })
    expect(taken.get(3)?.marks.map(({ key }) => key)).toEqual([
      ['user', '最後'],
      ['user', '一覧'],
    ])
    expect(taken.get(3)?.hiddenKeys).toEqual([])
  })

  it('キーが __proto__ でも、共通の原型を書き換えない', async () => {
    const { origin } = started(servePage(body))
    const flow = { ...flowWith(origin, { 汚れ: 'p' }), group: '__proto__' }
    const outcome = await runFlow(flow, options)
    expect(JSON.stringify(outcome)).toContain('{"__proto__":{"汚れ":"前"}}')
    expect({}).not.toHaveProperty('汚れ')
  })

  it('最後に取る値がなくても、途中の値だけを返す', async () => {
    const { origin } = started(servePage(body))
    const outcome = await runFlow(flowWith(origin, [], [take, click('進む')]), options)
    expect(outcome).toEqual({ status: 'succeeded', values: { 途中: '前' } })
  })
})

describe('runFlow', () => {
  it('ログインして MyPage の値を取得する', async () => {
    const { origin } = started(serveDemoSite())
    const steps: number[] = []
    const outcome = await runFlow(await demoFlow('demo-mypage', origin), {
      ...options,
      onStep: (index) => steps.push(index),
    })
    expect(outcome).toEqual({
      status: 'succeeded',
      values: { 会員ランク: 'ゴールド', ポイント: '12,480 pt' },
    })
    expect(steps).toEqual([0, 1, 2, 3, 4])
  })

  it('ログインに失敗すると値を取得する手順で止まり、画面を残す', async () => {
    const { origin } = started(serveDemoSite())
    const steps: number[] = []
    const outcome = await runFlow(await demoFlow('demo-login-failure', origin), {
      ...options,
      credentials: new Map(Object.entries(demoCredentials['demo-login-failure'])),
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
    const flow = flowWith(origin, { 値: 'p' }, [fillSecret('ID', 'パスワード')])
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
    const flow = flowWith(origin, { 値: 'p' }, [fillSecret('ID', 'パスワード')])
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
    const flow = flowWith(origin, { 状態: 'p' }, [fillSecret('ID')])
    expect(await runFlow(flow, options)).toMatchObject({ values: { 状態: '入力済み' } })
  })

  it('ログインに時間がかかっても、移った先の値を取得する', async () => {
    const page = (body: string) =>
      new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    const { origin } = started(
      serve(async ({ method, url }) => {
        if (new URL(url).pathname === '/mypage') return page('<p>着いた</p>')
        if (method === 'GET') return page('<form method="post"><button>ログイン</button></form>')
        // 3 秒以内にしない: 通信が落ち着くのを待つ間に移り終わり、遅いログインにならない
        await Bun.sleep(4000)
        return Response.redirect('/mypage', 303)
      }),
    )
    const flow = flowWith(origin, { 値: 'p' }, [click('ログイン')])
    expect(await runFlow(flow, { stepTimeoutMs: 8000 })).toMatchObject({ values: { 値: '着いた' } })
  })

  it('フローに書いた値を入力し、取得した文字列の中でも伏せない', async () => {
    const { origin } = started(
      servePage(
        `<label>検索 <input oninput="document.querySelector('p').textContent = this.value"></label>
        <p></p>`,
      ),
    )
    const flow = flowWith(origin, { 結果: 'p' }, [type('検索', 'トマト')])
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

    it.each<[string, string, PageAction]>([
      [
        '読み込みが落ち着いてから押した',
        `<p>更新前</p><button hidden onclick="${load()}">更新</button>
        <script>setTimeout(() => { document.querySelector('button').hidden = false }, 1000)</script>`,
        click('更新'),
      ],
      [
        '入力の少しあとに通信が始まる',
        `<p>更新前</p><label>検索 <input disabled oninput="${load(300)}"></label>
        <script>setTimeout(() => { document.querySelector('input').disabled = false }, 1000)</script>`,
        type('検索', 'トマト'),
      ],
    ])('%s場合も、通信が終わってから取得する', async (_, body, action) => {
      const { origin } = serveLateData(body, 700)
      const flow = flowWith(origin, { 値: 'p' }, [action])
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
      const flow = flowWith(origin, { 値: 'p' }, [click('検索'), click('詳細')])
      expect(await runFlow(flow, options)).toMatchObject({ values: { 値: '新しい詳細' } })
    })

    it('サーバーからの通知を受け続けるページでは、通知の接続が終わるのを待たない', async () => {
      const { origin } = serveLateData(
        `<p>更新前</p><button onclick="${load()}">更新</button>
        <script>new EventSource('/events')</script>`,
        700,
      )
      const flow = flowWith(origin, { 値: 'p' }, [click('更新')])
      const details: StepDetail[] = []
      const outcome = await runFlow(flow, {
        ...options,
        onDetail: (detail) => details.push(detail),
      })
      expect(outcome).toMatchObject({ values: { 値: '更新後' } })
      expect(details).not.toContain('通信が終わる前に進みました（古い内容かもしれません）')
    })

    it('通信が続くページでは、待つのを打ち切って取得し、ログに残す', async () => {
      const { origin } = serveLateData(`<p>表示中</p><script>${load()}</script>`, 8000)
      const flow = flowWith(origin, { 値: 'p' })
      const details: StepDetail[] = []
      const outcome = await runFlow(flow, {
        ...options,
        onDetail: (detail) => details.push(detail),
      })
      expect(outcome).toMatchObject({ values: { 値: '表示中' } })
      expect(details).toContain('通信が終わる前に進みました（古い内容かもしれません）')
    })
  })

  it('入力したシークレットが取得した文字列に含まれていれば伏せる', async () => {
    const { origin } = started(servePage('<label>ID <input></label><p>demo-user さん</p>'))
    const flow = flowWith(origin, { 名前: 'p' }, [fillSecret('ID')])
    expect(await runFlow(flow, options)).toEqual({
      status: 'succeeded',
      values: { 名前: '*** さん' },
    })
  })

  it.each([
    ['そのまま出た', '12345678', '会員番号 12345678', '会員番号 ***'],
    ['桁区切りの付いた', '12345678', '12,345,678', '***'],
    ['先頭が 0 の', '00123456', '00123456', '***'],
    ['全角で出た', '12345678', '１２３４５６７８', '***'],
  ])('%s数字のシークレットを、値と実行ログの両方で伏せる', async (_, secret, shown, value) => {
    const { origin } = started(servePage(`<label>ID <input></label><p>${shown}</p>`))
    const details: StepDetail[] = []
    const outcome = await runFlow(flowWith(origin, { 番号: 'p' }, [fillSecret('ID')]), {
      ...options,
      credentials: new Map([['ID', secret]]),
      onDetail: (detail) => details.push(detail),
    })
    expect(details.slice(1)).toEqual(['「番号」を探す場所: p', { key: '番号', source: '***' }])
    expect(outcome).toEqual({ status: 'succeeded', values: { 番号: value } })
  })

  it('全角で出た数字のシークレットを、失敗時の画像で伏せる', async () => {
    const { origin } = started(
      servePage(`<body style="margin: 0"><p style="margin: 0; height: 100px; background: #f00">
        １２３４５６７８</p><label>ID <input></label>`),
    )
    const outcome = await runFlow(flowWith(origin, { 番号: '.missing' }, [fillSecret('ID')]), {
      ...options,
      credentials: new Map([['ID', '12345678']]),
    })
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
    const flow = flowWith(origin, { 名前: 'p' }, [fillSecret('ID')])
    const details: StepDetail[] = []
    const outcome = await runFlow(flow, { ...options, onDetail: (detail) => details.push(detail) })
    expect(outcome).toMatchObject({ values: { 名前: '***' } })
    expect(details.at(-1)).toEqual({ key: '名前', source: '***' })
  })

  it('隠れた部分でタグに分かれたシークレットも、実行ログに残さない', async () => {
    const { origin } = started(
      servePage('<label>ID <input></label><p>表示<i hidden><b>demo</b><b>-user</b></i></p>'),
    )
    const flow = flowWith(origin, { 名前: 'p' }, [fillSecret('ID')])
    const details: StepDetail[] = []
    const outcome = await runFlow(flow, { ...options, onDetail: (detail) => details.push(detail) })
    expect(outcome).toMatchObject({ values: { 名前: '表示' } })
    expect(details.at(-1)).toEqual({ key: '名前', source: '***' })
  })

  it('要素が複数あると失敗の理由を示す', async () => {
    const { origin } = started(servePage('<p>1</p><p>2</p>'))
    expect(await runFlow(flowWith(origin, { 値: 'p' }), options)).toMatchObject({
      status: 'failed',
      error: '条件に合う要素が複数あります',
    })
  })
})

describe('手順ごとの画面', () => {
  async function takeShots(...flow: Parameters<typeof flowWith>) {
    const shots = new Map<number, TakenShot>()
    const outcome = await runFlow(flowWith(...flow), {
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
    const { outcome, shots } = await takeShots(origin, { 値: 'p' }, [click('変える')])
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
      [
        { name: '上', css: 'h1' },
        { name: '下', css: 'p' },
        listOf('一覧', {
          cells: [
            { name: '行', css: ':scope' },
            { name: '中', css: 'b' },
            { name: '外', css: 'i' },
          ],
        }),
      ],
      [click('押す')],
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
    const { shots } = await takeShots(origin, [plainList(css)])
    expect(shots.get(1)!.marks.map(({ key }) => key)).toEqual(keys)
    expect(shots.get(1)!.hiddenKeys).toEqual(hiddenKeys)
  })

  it('ページに出たシークレットを塗りつぶす', async () => {
    const { origin } = started(
      servePage(`<body style="margin: 0"><p style="margin: 0; height: 100px; background: #f00">
        demo-user</p><label>ID <input></label><b>値</b>`),
    )
    const { shots } = await takeShots(origin, { 値: 'b' }, [fillSecret('ID')])
    expect(await colorsIn(shots.get(2)!, [{ x: 600, y: 50 }])).not.toEqual([[255, 0, 0]])
  })

  it.each([
    ['1 行の値', 'input', 'demo-user'],
    ['改行で終わる値', 'textarea', 'demo-user\n'],
    ['途中に改行のある値', 'textarea', 'demo-user\nsecond'],
  ])('画面を撮れなかった理由に出たシークレットを、ログでは伏せる: %s', async (_, tag, secret) => {
    const { origin } = started(
      servePage(`<label>ID <${tag} oninput="const { value } = this
        document.createTreeWalker = () => { throw new Error('見本 ' + value) }"></${tag}></label>
        <b>値</b>`),
    )
    const logged = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const flow = flowWith(origin, { 値: 'b' }, [fillSecret('ID')])
      const credentials = new Map([['ID', secret]])
      const outcome = await runFlow(flow, { ...options, credentials, onShot: () => {} })
      expect(outcome.status).toBe('succeeded')
      const lines = logged.mock.calls.map((call) => Bun.inspect(call)).join('\n')
      expect(lines).toContain('見本 ***')
      expect(lines).not.toContain('demo-user')
    } finally {
      logged.mockRestore()
    }
  })

  it('失敗したときは、止まった手順までの画面を残す', async () => {
    const { origin } = started(servePage('<p>1</p>'))
    const { outcome, shots } = await takeShots(origin, { 値: 'p' }, [click('ない')])
    expect(outcome.status).toBe('failed')
    expect([...shots.keys()]).toEqual([0, 1])
  })
})
