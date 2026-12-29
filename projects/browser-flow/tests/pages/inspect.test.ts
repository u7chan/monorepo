import { afterEach, describe, expect, it } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openBrowser, openPage } from '../../src/server/browser'
import { parseFlow } from '../../src/server/flows/definition'
import type { PageText } from '../../src/shared/types'
import { saveFlow } from '../../src/server/flows/edit'
import { inspectPage } from '../../src/server/pages/inspect'
import { runFlow } from '../../src/server/runs/run-flow'
import {
  colorAt,
  flowWith,
  inspectLast,
  serve,
  serveDemoSite,
  servePage,
  temporaryDir,
} from '../helpers'

const servers: { stop: () => unknown }[] = []

function started<T extends { stop: () => unknown }>(server: T): T {
  servers.push(server)
  return server
}

async function largestDifference(images: string[]) {
  const [a, b] = await Promise.all(
    images.map(async (image) => {
      const source = new Image()
      source.src = `data:image/jpeg;base64,${image}`
      await source.decode()
      const context = new OffscreenCanvas(source.width, source.height).getContext('2d')!
      context.drawImage(source, 0, 0)
      return context.getImageData(0, 0, source.width, source.height).data
    }),
  )
  return a!.reduce((largest, value, index) => Math.max(largest, Math.abs(value - b![index]!)), 0)
}

async function textsOf(body: string) {
  const { origin } = started(servePage(body))
  return (await inspectLast({ url: origin }, { timeoutMs: 1500 })).texts
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()))
})

describe('画像', () => {
  const icon = (name: string) => `<img src="/img/${name}" width="20" height="20">`

  it('ファイル名を値として返し、ファイル名のないものは返さない', async () => {
    const texts = await textsOf(
      icon('rank_gold.png?ver=1.70') +
        '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="20" height="20"><p>文字</p>',
    )
    expect(texts.map(({ text, image }) => [text, image])).toEqual([
      ['rank_gold', true],
      ['文字', undefined],
    ])
  })

  it('ブラウザーが選んだ画像を、候補にも、保存した場所の値にも、実行の値にも使う', async () => {
    const { origin } = started(
      servePage(`<picture><source srcset="/gold.png"><img id="a" src="/default.png" width="20" height="20"></picture>
        <ul><li><img srcset="/silver.png 1x" width="20" height="20"></li></ul>`),
    )
    const list = { limit: null, cells: [{ name: '', css: 'img' }] }
    const lists = [{ css: 'li', limit: null, cells: [{ css: 'img', many: false }] }]
    const view = await inspectLast({ url: origin, saved: ['#a'], lists }, { timeoutMs: 1500 })
    expect(view.texts.map(({ text }) => text)).toEqual(['gold', 'silver'])
    expect([view.saved[0]!.text, view.lists]).toEqual(['gold', [[['silver']]]])
    const fields = [
      { name: 'a', css: '#a' },
      { name: 'b', css: 'li', list: { ...list, plain: true as const } },
    ]
    expect(await runFlow(flowWith(origin, fields), { stepTimeoutMs: 1500 })).toEqual({
      status: 'succeeded',
      values: { a: 'gold', b: ['silver'] },
    })
  })

  it('一覧の行ごとの画像と、保存した場所の画像を読む', async () => {
    const row = (...names: string[]) => `<li>${names.map((name) => icon(`${name}.png`)).join('')}`
    const { origin } = started(
      servePage(`<ul>${row('fdx', 'ap')}${row('back', 'fc')}</ul><h1>${icon('dx.png')}</h1>`),
    )
    const { texts } = await inspectLast({ url: origin }, { timeoutMs: 1500 })
    const { css, cell } = texts
      .find(({ text }) => text === 'ap')!
      .rows.find((item) => item.css.endsWith('ul > li'))!
    const lists = [{ css, limit: null, cells: [{ css: cell, many: false }] }]
    const view = await inspectLast({ url: origin, saved: ['h1 img'], lists }, { timeoutMs: 1500 })
    expect(view.saved).toEqual([{ css: 'h1 img', text: 'dx' }])
    expect(view.lists).toEqual([[['ap'], ['fc']]])
  })
})

describe('シークレットの入力', () => {
  const secret = 'top-secret-1'
  const fill = (css: string, credential = 'KEY') => ({
    kind: 'fill' as const,
    target: { by: 'css' as const, css: `css:light=${css}` },
    credential,
  })
  const click = {
    kind: 'click' as const,
    target: { by: 'css' as const, css: 'css:light=button' },
  }
  const credentials = new Map([['KEY', secret]])
  const block = 'display: block; width: 300px; height: 100px; margin: 0; padding: 0; border: 0'

  it('ページに出た値を、文字、名前、題名、写真のどれでも伏せる', async () => {
    const { origin } = started(
      servePage(`<body style="margin: 0; background: #fff">
        <input style="${block}; background: #0f0">
        <p style="${block}; background: #f00"></p>
        <button style="${block}; background: #00f" onclick="
          const { value } = document.querySelector('input')
          document.querySelector('p').textContent = 'ID ' + value
          document.title = this.textContent = value + ' さん'">表示</button>`),
    )
    const actions = [fill('input'), click]
    const view = await inspectPage(
      { url: origin, actions, saved: ['p'] },
      { timeoutMs: 1500, credentials },
    )
    expect(view.stopped).toBeNull()
    expect(JSON.stringify(view)).not.toContain(secret)
    expect([view.title, view.saved[0]?.text]).toEqual(['*** さん', 'ID ***'])
    const { image, controls } = view.shots.at(-1)!
    expect(controls.map(({ name }) => name)).toContain('*** さん')
    // 塗りつぶしの灰色は、しきい値より暗いので黒になる
    const browser = await openBrowser()
    const page = await openPage(browser, 5000)
    const colors = await Promise.all(
      [50, 150, 250].map((y) => page.evaluate(colorAt, { image, x: 290, y })),
    )
    await browser.close()
    expect(colors).toEqual(Array(3).fill([0, 0, 0]))
  })

  it.each([
    ['続けて', '<b>top-</b><b>secret-1</b>'],
    ['改行を挟んで', '<b>top-</b>\n  <i><b>secret</b></i>\n  <b>-1</b>'],
  ])('%s複数の要素に分かれた値も、写真では最小の範囲だけを塗りつぶす', async (_, parts) => {
    const { origin } = started(
      servePage(`<body style="margin: 0; background: #fff">
        <input style="${block}">
        <section style="background: #0f0; width: 600px">
          <p style="${block}; background: #f00">${parts}</p>
        </section>`),
    )
    const view = await inspectPage(
      { url: origin, actions: [fill('input')] },
      { timeoutMs: 1500, credentials },
    )
    const { image } = view.shots.at(-1)!
    const browser = await openBrowser()
    const page = await openPage(browser, 5000)
    const colors = await Promise.all(
      [290, 500].map((x) => page.evaluate(colorAt, { image, x, y: 150 })),
    )
    await browser.close()
    expect(colors).toEqual([
      [0, 0, 0],
      [0, 255, 0],
    ])
  })

  it('値を含む名前では、押すものを指定しない', async () => {
    const { origin } = started(
      servePage(`<input oninput="document.querySelector('button').textContent = this.value">
        <button>前</button>`),
    )
    const { actions } = await inspectPage(
      { url: origin, actions: [fill('input'), click] },
      { timeoutMs: 1500, credentials },
    )
    expect(actions[1]).toEqual(click)
  })

  it('別のサイトに移っていたら入力しない', async () => {
    const other = started(servePage('<input>'))
    const { origin } = started(serve(() => Response.redirect(other.origin)))
    const view = await inspectPage(
      { url: origin, actions: [fill('input')] },
      { timeoutMs: 1500, credentials },
    )
    expect(view.stopped).toContain('違うサイトに移動したため')
  })

  it('登録していなければ、入力の手前で止まる', async () => {
    const { origin } = started(servePage('<input>'))
    const view = await inspectPage(
      { url: origin, actions: [fill('input', 'OTHER')] },
      { timeoutMs: 1500, credentials },
    )
    expect(view.stopped).toContain('登録されていません')
  })
})

describe('途中の取得', () => {
  it('その時点の写真と値を返し、取れない値があっても先へ進む', async () => {
    const { origin } = started(
      servePage(
        '<p>前</p><button onclick="document.querySelector(`p`).textContent = `後`">進む</button>',
      ),
    )
    const view = await inspectPage(
      {
        url: origin,
        actions: [
          {
            kind: 'extract',
            fields: [
              { name: '', css: 'p' },
              { name: '', css: 'b' },
              { name: '', css: 'p', list: { limit: null, cells: [{ name: '', css: ':scope' }] } },
            ],
          },
          { kind: 'click', target: { by: 'css', css: 'button' } },
        ],
        saved: ['p'],
      },
      { timeoutMs: 1500 },
    )
    expect(view.midway).toEqual([
      {
        saved: [
          { css: 'p', text: '前' },
          { css: 'b', text: null },
        ],
        lists: [[['前']]],
      },
    ])
    expect(view.saved).toEqual([{ css: 'p', text: '後' }])
    expect(view.shots.map(({ texts }) => texts[0]?.text)).toEqual(['前', '前', '後'])
  })
})

describe('写真で選んだ値の実行', () => {
  const slowPage = (body: string, script: string) =>
    serve(async ({ url }) => {
      if (new URL(url).pathname === '/data') {
        await Bun.sleep(400)
        return new Response('')
      }
      return new Response(`${body}<script>fetch('/data').then(() => { ${script} })</script>`, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    })

  it.each([
    [
      '中身があとから入る',
      () =>
        slowPage('<p id="a">読み込み中</p>', `document.querySelector('p').textContent = '1,234円'`),
      '1,234円',
    ],
    [
      '行があとから増える',
      () =>
        slowPage(
          '<ul><li>A 100円</li><li>C 300円</li></ul>',
          `document.querySelector('ul').insertAdjacentHTML('afterbegin', '<li>B 200円</li>')`,
        ),
      'A 100円',
    ],
    [
      '同じクラスが shadow root の中にもある',
      () =>
        servePage(
          `<p class="price">500円</p>
          <div><template shadowrootmode="open"><p class="price">900円</p></template></div>`,
        ),
      '500円',
    ],
  ])('%sページでも、選んだ値を取得する', async (_, open, text) => {
    const { origin } = started(open())
    const source = (await inspectLast({ url: origin }, { timeoutMs: 1500 })).texts.find(
      (item) => item.text === text,
    )!
    const dir = await temporaryDir()
    const id = await saveFlow(dir, {
      url: origin,
      name: '例',
      description: '',
      actions: [],
      fields: [{ name: '値', css: source.css }],
      screenshots: true,
    })
    const flow = parseFlow(await readFile(join(dir, `${id}.json`), 'utf8'))
    expect(await runFlow(flow, { stepTimeoutMs: 1500 })).toEqual({
      status: 'succeeded',
      values: { 値: text },
    })
  })
})

describe('一覧の行', () => {
  const rowOf = (view: { texts: PageText[] }, text: string, list: string) =>
    view.texts
      .find((item) => item.text === text)!
      .rows.find(({ css }) => css.endsWith(`.${list} > li`))

  it('一部の行だけの印に左右されず、同じ位置の文字を同じ場所で表す', async () => {
    const { origin } = started(serveDemoSite())
    const view = await inspectLast({ url: `${origin}/news` }, { timeoutMs: 1500 })
    const css = 'css:light=ul.topics > li'
    expect(rowOf(view, '駅前の図書館が改装を終えて再開', 'topics')).toEqual({
      css,
      index: 0,
      cell: 'a',
    })
    expect(rowOf(view, '市営バスが新しい路線を試験運行', 'topics')).toEqual({
      css,
      index: 2,
      cell: 'a',
    })
    expect(rowOf(view, '38件', 'articles')).toMatchObject({ index: 2, cell: 'span.comments' })
  })

  it('行の中で繰り返すものだけに、全部を指す場所を付ける', async () => {
    const { origin } = started(serveDemoSite())
    const view = await inspectLast({ url: `${origin}/news` }, { timeoutMs: 1500 })
    const many = ['交通', '学校', 'ダミー新聞', '38件', '川沿いの遊歩道に新しいベンチ'].map(
      (text) => rowOf(view, text, 'articles')!.many,
    )
    expect(many).toEqual(['a.tag', 'a.tag', undefined, undefined, undefined])
  })

  it('名前がなくても、行の中の並びを全部指せる', async () => {
    const row = (tags: string) => `<li><b>題</b><div>${tags}</div></li>`
    const texts = await textsOf(
      `<ul class="list">${row('<i>x</i><i>y</i>')}${row('<i>z</i>')}</ul>`,
    )
    const many = ['x', 'z', '題'].map((text) => rowOf({ texts }, text, 'list')!.many)
    expect(many).toEqual(['i', 'i', undefined])
  })

  it('並びの外にも付くクラスでは、並びの中だけを指す', async () => {
    const row = (tags: string) =>
      `<li><div class="org"><a class="link">機関</a></div><p>${tags}</p></li>`
    const tag = (text: string) => `<b><a class="link">${text}</a></b>`
    const texts = await textsOf(`<ul class="list">${row(tag('x') + tag('y'))}${row(tag('z'))}</ul>`)
    const many = ['x', 'z', '機関'].map((text) => rowOf({ texts }, text, 'list')!.many)
    expect(many).toEqual(['b > a:nth-of-type(1)', 'b > a:nth-of-type(1)', undefined])
    expect(rowOf({ texts }, 'z', 'list')!.cell).toBe(rowOf({ texts }, 'x', 'list')!.cell)
  })

  it('並びごとに、1 件分の枠を返す', async () => {
    const { origin } = started(serveDemoSite())
    const { groups } = await inspectLast({ url: `${origin}/news` }, { timeoutMs: 1500 })
    const rows = groups.find(({ css }) => css.endsWith('ul.articles > li'))!.rows
    expect(rows.map(({ index }) => index)).toEqual([0, 1, 2])
    expect(rows[1]!.y).toBeGreaterThanOrEqual(rows[0]!.y + rows[0]!.height)
  })

  it('確かめるときも、実行と同じ行を飛ばす', async () => {
    const { origin } = started(serveDemoSite())
    const cells = [
      { css: '.title', many: false },
      { css: '.comments', many: false, required: true },
    ]
    const lists = [{ css: '.articles li', skip: 1, limit: null, cells }]
    const view = await inspectLast({ url: `${origin}/news`, lists }, { timeoutMs: 1500 })
    expect(view.lists).toEqual([[['川沿いの遊歩道に新しいベンチ', '38件']]])
  })

  it('保存した一覧を読み、手書きの場所でも写真の文字と結び付ける', async () => {
    const { origin } = started(serveDemoSite())
    const lists = [
      {
        css: '.articles li',
        limit: 2,
        cells: [
          { css: '.source', many: false },
          { css: '.comments', many: false },
          { css: '.tag', many: true },
        ],
      },
      { css: '.missing', limit: null, cells: [{ css: 'a', many: false }] },
    ]
    const view = await inspectLast({ url: `${origin}/news`, lists }, { timeoutMs: 1500 })
    expect(view.lists).toEqual([
      [
        ['ダミー新聞', '1,204件', ['交通', 'アプリ']],
        ['架空タイムズ', null, ['食', '学校', '地域']],
      ],
      null,
    ])
    const { rows } = view.texts.find(({ text }) => text === '架空タイムズ')!
    expect(rows).toContainEqual({ css: '.articles li', index: 1, cell: '.source' })
  })
})

describe('inspectPage', () => {
  it('写真の大きさとタイトルを返し、見つけた場所からそのまま同じ文字を取得できる', async () => {
    const { origin } = started(serveDemoSite())
    const view = await inspectLast({ url: `${origin}/prices` }, { timeoutMs: 1500 })
    expect(view).toMatchObject({ title: 'ダミー会員サイト', width: 1280, cropped: false })
    expect(Buffer.from(view.image, 'base64').subarray(0, 2).toString('hex')).toBe('ffd8')
    expect(view.texts.map(({ text }) => text)).toContain('198円')
    const fields = view.texts.map(({ css }, index) => ({ name: `v${index}`, css }))
    const flow = flowWith(`${origin}/prices`, fields)
    expect(await runFlow(flow, { stepTimeoutMs: 1500 })).toEqual({
      status: 'succeeded',
      values: Object.fromEntries(view.texts.map(({ text }, index) => [`v${index}`, text])),
    })
  })

  it.each([
    ['ID', '<p id="total">1</p><p>2</p>', 'css:light=#total'],
    ['クラス', '<p class="total">1</p><p>2</p>', 'css:light=p.total'],
    [
      '自動生成らしい名前を避けた位置',
      '<p id="r1" class="css-1a2b">1</p><p>2</p>',
      'css:light=body > p:nth-of-type(1)',
    ],
  ])('%sで場所を表す', async (_, body, css) => {
    expect((await textsOf(body))[0]).toMatchObject({ text: '1', css })
  })

  it('保存済みの場所は、同じ書き方のまま一覧に入れ、取れないものと区別する', async () => {
    const { origin } = started(
      servePage(
        '<p id="total">100円</p><p class="a">1</p><p class="a">2</p><p style="height:9000px"></p><i>下</i>',
      ),
    )
    const saved = ['body > p:first-child', 'p.a', '.missing', '((', 'i']
    const view = await inspectLast({ url: origin, saved }, { timeoutMs: 1500 })
    expect(view.texts.map(({ css }) => css)).toContain('body > p:first-child')
    expect(view.saved).toEqual([
      { css: 'body > p:first-child', text: '100円' },
      { css: 'p.a', text: null },
      { css: '.missing', text: null },
      { css: '((', text: null },
      { css: 'i', text: '下' },
    ])
  })

  it('通信が落ち着いたあとに表示される値も、保存済みなら待って見つける', async () => {
    const { origin } = started(
      servePage(
        `<script>setTimeout(() => { document.body.innerHTML = '<p id="late">届いた</p>' }, 1200)</script>`,
      ),
    )
    const view = await inspectLast({ url: origin, saved: ['#late'] }, { timeoutMs: 1500 })
    expect(view.saved).toEqual([{ css: '#late', text: '届いた' }])
    expect(view.texts.map(({ css }) => css)).toEqual(['#late'])
  })

  it('保存済みの値を待つ間にページが伸びても、写真に収める', async () => {
    const { origin } = started(
      servePage(
        `<p>上</p><script>setTimeout(() => {
          document.body.insertAdjacentHTML('beforeend', '<div style="height:1500px"></div><p id="late">99円</p>')
        }, 1200)</script>`,
      ),
    )
    const view = await inspectLast({ url: origin, saved: ['#late'] }, { timeoutMs: 1500 })
    expect(view.height).toBeGreaterThan(1500)
    expect(view.texts.map(({ text }) => text)).toEqual(['上', '99円'])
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
      `<body><script>fetch('/').then(() => { document.body.innerHTML = '<p>届いた</p>' })</script>`,
    )
    expect(texts.map(({ text }) => text)).toEqual(['届いた'])
  })

  it('長いページは上の部分だけを返す', async () => {
    const { origin } = started(servePage('<p>上</p><div style="height:9000px"></div><p>下</p>'))
    const view = await inspectLast({ url: origin }, { timeoutMs: 1500 })
    expect(view).toMatchObject({ height: 6000, cropped: true })
    expect(view.texts.map(({ text }) => text)).toEqual(['上'])
  })

  describe('長いページ', () => {
    const lines = Array.from({ length: 90 }, (_, index) => `<p class="line">${index}行目</p>`).join(
      '',
    )
    const lineStyle = '.line { height: 100px; margin: 0 }'
    const bar = '<div class="bar"></div>'

    it.each([
      ['普通の', '', ''],
      ['body で中央に寄せる', 'body { display: flex; place-items: center; min-height: 100vh }', ''],
      ['高さを % で指定した', 'html, body, .bar { height: 100% }', bar],
      ['横にはみ出す要素がある', 'body { width: 700px } .bar { width: 1200px; height: 50px }', bar],
      ['body の高さに上限がある', 'html, body { height: 100% } body { max-height: 100% }', ''],
      ['body の横を隠す', 'html, body { overflow-x: hidden }', ''],
      [
        'body の高さがゆっくり変わる',
        'html, body { height: 100% } body { transition: all 0.5s }',
        '',
      ],
      [
        '中の要素の高さがゆっくり変わる',
        'html, body, .bar { height: 100% } * { transition: all 0.5s }',
        bar,
      ],
      [
        'スタイルをスクリプトで足した',
        '',
        `<script>
          const sheet = new CSSStyleSheet()
          sheet.replaceSync('.line { background: blue }')
          document.adoptedStyleSheets = [sheet]
        </script>`,
      ],
      [
        'body の高さを強く指定した',
        'html { height: 100% } html:root:root > body { height: 100% !important }',
        '',
      ],
      [
        'body の高さの上限を強く指定した',
        'html, body { height: 100% }',
        `<div></div><script>document.body.style.setProperty('max-height', '100%', 'important')</script>`,
      ],
      [
        'body からはみ出す部分を強く隠した',
        'body { width: 700px } .bar { width: 1200px; height: 50px }',
        `${bar}<script>document.body.style.setProperty('overflow', 'hidden', 'important')</script>`,
      ],
      [
        'body のゆっくりした変化を強く指定した',
        'html, body { height: 100% } body { transition: all 0.5s !important }',
        '',
      ],
      ['body が縦並びの', 'body { display: flex; flex-direction: column; height: 100vh }', bar],
    ])('%sページでも、写真と文字の位置は切らずに撮ったものと同じ', async (_, css, top) => {
      const { origin } = started(
        servePage(
          `<!doctype html><style>${lineStyle} .bar { background: red } ${css}</style>${top}<div>${lines}</div>`,
        ),
      )
      const view = await inspectLast({ url: origin }, { timeoutMs: 5000 })
      const browser = await openBrowser()
      const page = await openPage(browser, 5000)
      await page.goto(origin)
      const positions = await page.evaluate(() =>
        [...document.querySelectorAll('.line')].map((line) => {
          const range = document.createRange()
          range.selectNodeContents(line)
          const { y, bottom } = range.getBoundingClientRect()
          return { text: line.textContent, y, bottom }
        }),
      )
      const whole = await page.screenshot({
        fullPage: true,
        clip: { x: 0, y: 0, width: 1280, height: 6000 },
        type: 'jpeg',
        quality: 75,
      })
      const difference = await page.evaluate(largestDifference, [
        view.image,
        whole.toString('base64'),
      ])
      await browser.close()
      expect(view.texts.map(({ text, y }) => ({ text, y }))).toEqual(
        positions.filter(({ bottom }) => bottom <= 6000).map(({ text, y }) => ({ text: text!, y })),
      )
      // 0 にしない: 文字の縁の色は、撮るたびにわずかに変わる
      expect(difference).toBeLessThan(32)
    })
  })

  describe('中の枠がスクロールするページ', () => {
    const lines = Array.from({ length: 40 }, (_, index) => `<p class="line">${index}行目</p>`)
    const style = `<style>
      body { margin: 0 } .line { height: 100px; margin: 0 }
      .line:last-child { background: #00f }
    </style>`
    const inner = (css: string, body: string) =>
      started(servePage(`<!doctype html>${style}<style>${css}</style>${body}`))
    const main = `<main>${lines.join('')}</main>`

    it.each([
      [
        'body が枠になる',
        'html, body { height: 100%; overflow-x: hidden } body { display: flex }',
        main,
      ],
      [
        '見出しの下が枠になる',
        `body { display: flex; flex-direction: column; height: 100vh; overflow: hidden }
        main { flex: 1 1 0px; min-height: 0; overflow-y: auto }`,
        `<header>見出し</header>${main}`,
      ],
      [
        'メニューの横が枠になる',
        `body > div { display: flex; height: 100vh } nav { width: 200px; overflow-y: auto }
        main { flex: 1; height: 100%; overflow-y: scroll }`,
        `<div><nav>メニュー</nav>${main}</div>`,
      ],
      [
        '格子の 1 マスが枠になる',
        `body { display: grid; grid-template: 60px minmax(0, 1fr) / 200px 1fr; height: 100vh }
        header { grid-column: 1 / -1 } main { overflow: auto }`,
        `<header>見出し</header><nav>メニュー</nav>${main}`,
      ],
      [
        '画面に固定した枠の',
        '.app { position: fixed; inset: 0 } main { position: absolute; inset: 50px 0 0 200px; overflow: auto }',
        `<div class="app">${main}</div>`,
      ],
    ])('%sページも、下まで写して選べる', async (_, css, body) => {
      const { origin } = inner(css, body)
      const view = await inspectLast({ url: origin }, { timeoutMs: 1500 })
      const last = view.texts.find(({ text }) => text === '39行目')!
      expect(view.texts.filter(({ text }) => text.endsWith('行目'))).toHaveLength(40)
      expect(view.cropped).toBe(false)
      const browser = await openBrowser()
      const page = await openPage(browser, 5000)
      const color = await page.evaluate(colorAt, {
        image: view.image,
        x: last.x + 1,
        y: last.y + last.height + 20,
      })
      await browser.close()
      expect(color).toEqual([0, 0, 255])
    })

    it('枠の中身が長すぎれば、上の部分だけを返す', async () => {
      const { origin } = inner(
        'html, body { height: 100%; overflow-x: hidden }',
        `${main}<div style="height:9000px"></div><p>下</p>`,
      )
      const view = await inspectLast({ url: origin }, { timeoutMs: 1500 })
      expect(view).toMatchObject({ height: 6000, cropped: true })
      expect(view.texts.map(({ text }) => text)).toEqual(lines.map((_, index) => `${index}行目`))
    })

    it.each([
      [
        '小さな枠の下',
        'main { height: 300px; overflow: auto } .line { height: 300px }',
        `${main}<p>100円</p>`,
      ],
      [
        '中央に置いた小さな枠の中',
        `main { position: fixed; top: 50%; left: 50%; width: 600px; height: 400px;
          transform: translate(-50%, -50%); overflow: auto }`,
        `<main><p>100円</p>${lines.join('')}</main>`,
      ],
      [
        '中央に置いた大きな枠の中',
        `main { position: fixed; top: 50%; left: 50%; width: 1000px; height: 600px;
          transform: translate(-50%, -50%); overflow: auto }`,
        `<main><p>100円</p>${lines.join('')}</main>`,
      ],
      [
        '1 画面ずつめくる枠の中',
        `body { overflow: hidden } main { height: 100vh; overflow: auto }
        section { position: relative; height: 100%; overflow: hidden } p { position: absolute; top: 50%; translate: 0 -50% }`,
        '<main><section><p>100円</p></section><section><p>200円</p></section></main>',
      ],
    ])('%sの値は、開く前と同じ位置で選べる', async (_, css, body) => {
      const { origin } = inner(css, body)
      const browser = await openBrowser()
      const page = await openPage(browser, 5000)
      await page.goto(origin)
      const box = await page.getByText('100円').boundingBox()
      await browser.close()
      const { texts } = await inspectLast({ url: origin }, { timeoutMs: 1500 })
      const { y, height } = texts.find(({ text }) => text === '100円') ?? { y: NaN, height: NaN }
      expect(y + height / 2).toBeCloseTo(box!.y + box!.height / 2, -1)
    })

    it('ページ全体もスクロールするなら、中の枠は開かない', async () => {
      const { origin } = inner(
        'main { height: 300px; overflow: auto }',
        `${main}<p id="below">枠の下</p><div style="height:1000px"></div>`,
      )
      const { texts } = await inspectLast({ url: origin }, { timeoutMs: 1500 })
      expect(texts.find(({ text }) => text === '枠の下')!.y).toBeLessThan(400)
    })
  })

  it('開いた直後に動いている長いページは、動き終わった位置を返す', async () => {
    const texts = await textsOf(
      `<style>body { margin: 0 } p { margin: 0 } div { height: 0; transition: height 9s }</style>
      <div></div><p>本文</p><p style="height:9000px"></p>
      <script>
        document.querySelector('div').getBoundingClientRect()
        document.querySelector('div').style.height = '600px'
      </script>`,
    )
    expect(texts[0]?.y).toBeGreaterThanOrEqual(600)
  })

  it('エラーのページは失敗にする', async () => {
    const { origin } = started(serve(() => new Response('なし', { status: 404 })))
    await expect(inspectPage({ url: origin }, { timeoutMs: 1500 })).rejects.toThrow(
      'ページが 404 を返しました',
    )
  })
})
