import { afterEach, describe, expect, it } from 'bun:test'
import { inspectPage } from '../../src/server/pages/inspect'
import type { PageAction, Target } from '../../src/shared/types'
import { inspectLast, serve, servePage } from '../helpers'

const servers: { stop: () => unknown }[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()))
})

describe('写真での操作', () => {
  const open = (body: string, actions?: PageAction[]) => {
    const server = servePage(body)
    servers.push(server)
    return inspectLast({ url: server.origin, actions }, { timeoutMs: 1500 })
  }
  const click = (css: string): PageAction => ({
    kind: 'click',
    target: { by: 'css', css: `css:light=${css}` },
  })

  it('途中で URL を開き、開いた先を写す', async () => {
    const other = servePage('<title>移動先</title><button>先のボタン</button>')
    servers.push(other)
    const { title, controls, stopped } = await open('<button>元のボタン</button>', [
      { kind: 'goto', url: other.origin },
    ])
    expect([title, controls.map(({ name }) => name), stopped]).toEqual([
      '移動先',
      ['先のボタン'],
      null,
    ])
  })

  it('途中の URL がエラーを返したら、開く直前の写真を残して止まる', async () => {
    const missing = serve(() => new Response('', { status: 404 }))
    servers.push(missing)
    const { controls, stopped } = await open('<button>元のボタン</button>', [
      { kind: 'goto', url: missing.origin },
    ])
    expect(controls.map(({ name }) => name)).toEqual(['元のボタン'])
    expect(stopped).toContain('を開く操作で止まりました（ページが 404 を返しました）')
  })

  it('押せるものと、文字を入れられる欄を返す', async () => {
    const { controls } = await open(`
      <button>検索する</button><a href="/next">次へ</a><a>飾り</a>
      <label>品名 <input></label><input type="search" placeholder="店を探す"><textarea title="メモ"></textarea>
      <label><input type="checkbox">在庫あり</label><input type="submit" value="送信">
      <div style="cursor: pointer"><b>絞り込み</b></div><button><img alt="閉じる" width="9" height="9"></button>`)
    expect(controls.map(({ kind, name }) => [kind, name])).toEqual([
      ['click', '検索する'],
      ['click', '次へ'],
      ['fill', '品名'],
      ['fill', '店を探す'],
      ['fill', 'メモ'],
      ['click', '在庫あり'],
      ['click', '送信'],
      ['click', '絞り込み'],
      ['click', '閉じる'],
    ])
  })

  it('パスワード欄は、「表示」で文字が見える状態でも、パスワード欄として返す', async () => {
    const { controls } = await open(`
      <input aria-label="A" type="password"><input aria-label="B" autocomplete="current-password">
      <input aria-label="C">`)
    expect(controls.map(({ name, password }) => [name, password])).toEqual([
      ['A', true],
      ['B', true],
      ['C', false],
    ])
  })

  it('操作できないものは返さない', async () => {
    const { controls } = await open(`
      <input type="date"><input readonly><input type="password" readonly>
      <select style="cursor: pointer"><option>1</option></select>
      <button disabled>押せない</button><button style="visibility: hidden">隠れた</button>`)
    expect(controls).toEqual([])
  })

  it.each<[string, string, string, Target]>([
    ['役割と名前', '<button>検索</button>', 'button', { by: 'role', role: 'button', name: '検索' }],
    [
      '記号を含む名前',
      '<button aria-label="It\'s &quot;次&quot;: 2 \\">→</button>',
      'button',
      { by: 'role', role: 'button', name: 'It\'s "次": 2 \\' },
    ],
    [
      'ラベルが指す欄',
      '<label style="cursor: pointer"><input type="checkbox">在庫あり</label>',
      'label',
      { by: 'role', role: 'checkbox', name: '在庫あり' },
    ],
    ['文字', '<div class="tab"><b>一覧</b></div>', 'div.tab', { by: 'text', text: '一覧' }],
  ])('操作した場所を%sで表す', async (_, body, css, target) => {
    expect((await open(body, [click(css)])).actions).toEqual([{ kind: 'click', target }])
  })

  it.each([
    ['同じ名前のものがほかにある', '<button id="a">開く</button><button>開く</button>', '#a'],
    ['名前がない', '<button id="a"><svg width="9" height="9"></svg></button>', '#a'],
    ['名前が長い', `<button id="a">${'商品の説明'.repeat(9)}</button>`, '#a'],
    [
      '中のボタンにだけ短い名前がある',
      `<div id="a"><button>お気に入り</button>${'商品の説明'.repeat(9)}</div>`,
      '#a',
    ],
  ])('%sなら、選んだ場所のまま表す', async (_, body, css) => {
    expect((await open(body, [click(css)])).actions).toEqual([click(css)])
  })

  it.each([
    [
      '見えない大きさにした',
      'position: absolute; width: 1px; height: 1px; clip-path: inset(50%)',
      '',
    ],
    ['透明にして潰した', 'opacity: 0; width: 0; height: 0', ''],
    [
      '別の要素を重ねた',
      '',
      '<span style="position: absolute; inset: 0; background: #ccc"></span>',
    ],
  ])('チェックボックスを%sラベルも、選んだとおりに押せる', async (_, style, cover) => {
    const body = `<label style="cursor: pointer; position: relative; display: block">
        <input type="checkbox" style="${style}" onchange="document.querySelector('p').textContent = '在庫だけ'">在庫あり${cover}
      </label><p>すべて</p>`
    const { texts } = await open(body, [click('label')])
    expect(texts.map(({ text }) => text)).toContain('在庫だけ')
  })

  it.each([
    ['空の', '', '<p>外側</p>'],
    [
      '中に別のリンクがある',
      `<a href="#x" onclick="event.stopPropagation(); document.querySelector('p').textContent = '内側'">詳細</a>`,
      '<p>前</p>',
    ],
  ])('%s要素を選ぶと、その要素を押す', async (_, inner, after) => {
    const body = `<div id="a" style="cursor: pointer; width: 400px; height: 200px"
      onclick="document.querySelector('p').textContent = '外側'">${inner}</div>${after}`
    const { actions, texts } = await open(body, [click('#a')])
    expect(actions).toEqual([click('#a')])
    expect(texts.map(({ text }) => text)).toContain('外側')
  })

  it.each([
    ['リンク', '<a href="/slow" target="_blank">開く</a>', 'a'],
    ['スクリプト', `<button onclick="window.open('/slow')">開く</button>`, 'button'],
  ])('応答の遅い新しいタブを%sで開いたときも、理由を示して止まる', async (_, body, css) => {
    const server = serve(async ({ url }) => {
      if (new URL(url).pathname === '/slow') await Bun.sleep(5000)
      return new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    })
    servers.push(server)
    const { stopped } = await inspectPage(
      { url: server.origin, actions: [click(css)] },
      { timeoutMs: 1500 },
    )
    expect(stopped).toContain('新しいタブが開く操作には対応していません')
  })

  it('押したあとに中の枠が読み込まれても、新しいタブとはみなさない', async () => {
    const body = `<button onclick="document.querySelector('iframe').src = '/inner'">開く</button>
      <iframe></iframe>`
    expect((await open(body, [click('button')])).actions).toHaveLength(1)
  })

  it('読み込んだだけで新しいタブを出すページも開ける', async () => {
    const { texts } = await open('<p>1円</p><script>window.open("about:blank")</script>')
    expect(texts.map(({ text }) => text)).toEqual(['1円'])
  })

  it.each([
    ['続いている', 9000, false],
    ['終わった', 0, true],
  ])('通信が%s写真かどうかを返す', async (_, ms, settled) => {
    const server = serve(async ({ url }) => {
      if (new URL(url).pathname === '/data') await Bun.sleep(ms)
      return new Response('<p>1円</p><script>if (!location.hash) fetch("/data")</script>', {
        headers: { 'Content-Type': 'text/html' },
      })
    })
    servers.push(server)
    expect((await inspectLast({ url: server.origin }, { timeoutMs: 1500 })).settled).toBe(settled)
  })

  it.each([
    [
      'パスワード欄に文字',
      'input',
      '<input type="password">',
      'パスワード欄には、文字ではなくシークレットを入力してください',
    ],
    [
      'パスワード欄のラベルに文字',
      'label',
      '<label>合言葉 <input type="password"></label>',
      'パスワード欄には、文字ではなくシークレットを入力してください',
    ],
    ['数字の欄に数字以外', 'input', '<input type="number">', 'この欄には数字だけを入力できます'],
  ])('%sを入力する操作は、理由を示して断る', async (_, css, body, message) => {
    const target: Target = { by: 'css', css }
    expect((await open(body, [{ kind: 'fill', target, text: 'abc' }])).stopped).toContain(message)
  })

  it('手で書いた場所は書き換えない', async () => {
    const action: PageAction = { kind: 'click', target: { by: 'css', css: '.search' } }
    expect((await open('<button class="search">検索</button>', [action])).actions).toEqual([action])
  })

  it.each([
    ['見つからない', '<p>1</p>', '「検索」を押す操作で止まりました（時間内に終わりませんでした）'],
    [
      '別の要素に隠れている',
      '<button>検索</button><div style="position: fixed; inset: 0">お知らせ</div>',
      '「検索」を押す操作で止まりました（別の要素が重なっていて押せませんでした）',
    ],
    [
      '新しいタブが開く',
      '<button onclick="window.open(location.href)">検索</button>',
      '新しいタブが開く操作には対応していません',
    ],
  ])('%sときは、理由を示して止まる', async (_, body, message) => {
    const target: Target = { by: 'role', role: 'button', name: '検索' }
    expect((await open(body, [{ kind: 'click', target }])).stopped).toContain(message)
  })

  describe('手順ごとの写真', () => {
    const visit = (body: string, actions: PageAction[]) => {
      const server = servePage(body)
      servers.push(server)
      return inspectPage({ url: server.origin, actions }, { timeoutMs: 1500 })
    }
    const counter = `<button onclick="document.querySelector('p').textContent += '+'">足す</button><p>0</p>`
    const textsIn = (shots: { texts: { text: string }[] }[]) =>
      shots.map(({ texts }) => texts.at(-1)!.text)

    it('各操作の直前と、すべての操作のあとを、順番に返す', async () => {
      const { shots, stopped } = await visit(counter, [click('button'), click('button')])
      expect(textsIn(shots)).toEqual(['0', '0+', '0++'])
      expect(new Set(shots.map(({ image }) => image)).size).toBe(3)
      expect(stopped).toBeNull()
    })

    it('写真ごとに、次に操作する場所を返す', async () => {
      const link: PageAction = { kind: 'click', target: { by: 'text', text: 'ない' } }
      const { shots } = await visit(counter, [click('button'), link])
      const [first, second] = shots
      const { x, y, width, height } = first!.controls[0]!
      expect(first!.chosen).toEqual({ x, y, width, height })
      expect(second!.chosen).toBeNull()
    })

    it('途中で止まったら、止まった操作の直前までの写真と、終わった操作を返す', async () => {
      const { shots, actions, stopped } = await visit(counter, [
        click('button'),
        click('.missing'),
        click('button'),
      ])
      expect(textsIn(shots)).toEqual(['0', '0+'])
      expect(actions).toHaveLength(1)
      expect(stopped).toContain('時間内に終わりませんでした')
    })

    it.each([
      [
        '中の枠がスクロールする',
        'body { margin: 0; height: 100vh; overflow: auto } p { height: 3000px }',
        'document.body.scrollTop = 120',
      ],
      ['写真に収まらないほど長い', 'body { overflow-x: hidden } p { height: 9000px }', ''],
    ])('%sページも、撮る前の状態に戻してから操作する', async (_, css, prepare) => {
      const state = `JSON.stringify([
        document.body.clientHeight, document.body.scrollTop, getComputedStyle(document.body).overflow,
        document.adoptedStyleSheets.length, document.body.getAttributeNames(),
      ])`
      const { shots } = await visit(
        `<!doctype html><style>${css} button, output { position: fixed; top: 0 } output { left: 200px }</style>
        <button>調べる</button><output>前</output><p></p>
        <script>
          ${prepare}
          const before = ${state}
          document.querySelector('button').onclick = () => {
            document.querySelector('output').textContent = ${state} === before ? '同じ' : ${state}
          }
        </script>`,
        [click('button')],
      )
      expect(shots[1]!.texts.map(({ text }) => text)).toContain('同じ')
    })
  })
})
