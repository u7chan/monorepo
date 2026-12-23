import { afterEach, describe, expect, it } from 'bun:test'
import { inspectPage } from '../../src/server/pages/inspect'
import type { PageAction, Target } from '../../src/shared/types'
import { servePage } from '../helpers'

const servers: { stop: () => unknown }[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()))
})

describe('写真での操作', () => {
  const open = (body: string, actions?: PageAction[]) => {
    const server = servePage(body)
    servers.push(server)
    return inspectPage(server.origin, 1500, [], actions)
  }
  const click = (css: string): PageAction => ({
    kind: 'click',
    target: { by: 'css', css: `css:light=${css}` },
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

  it('パスワード欄と、操作できないものは返さない', async () => {
    const { controls } = await open(`
      <input type="password"><input type="date"><input readonly>
      <select style="cursor: pointer"><option>1</option></select>
      <button disabled>押せない</button><button style="visibility: hidden">隠れた</button>`)
    expect(controls).toEqual([])
  })

  it.each<[string, string, string, Target]>([
    ['役割と名前', '<button>検索</button>', 'button', { by: 'role', role: 'button', name: '検索' }],
    [
      '記号を含む名前',
      `<button aria-label='"次": 2'>→</button>`,
      'button',
      { by: 'role', role: 'button', name: '"次": 2' },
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
    await expect(open(body, [{ kind: 'click', target }])).rejects.toThrow(message)
  })
})
