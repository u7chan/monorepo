import { describe, expect, it } from 'bun:test'
import { describeStep, parseFlow, requiredSecrets } from '../../src/server/flows/definition'

function source(steps: string, baseUrl = 'https://example.com') {
  return `id: sample\nname: 例\ndescription: 例の説明\nbaseUrl: ${baseUrl}\nsteps:\n${steps}\n`
}

describe('parseFlow', () => {
  it('5つの命令を読み込む', () => {
    const flow = parseFlow(
      source(`  - goto: /login
  - fill: { label: ID, secret: EXAMPLE_ID }
  - click: { role: button, name: ログイン }
  - waitForUrl: /mypage
  - extract:
      ポイント: { css: .point, type: number }
      ランク: { text: ゴールド }`),
    )
    expect(flow.steps.map(({ kind }) => kind)).toEqual([
      'goto',
      'fill',
      'click',
      'waitForUrl',
      'extract',
    ])
    expect(requiredSecrets(flow)).toEqual(['EXAMPLE_ID'])
  })

  it.each([
    ['知らない命令', '  - goto: /\n  - press: Enter', '2番目のステップ: 「press」という命令は'],
    ['1ステップに複数の命令', '  - goto: /\n    click: { text: a }', '命令を1つだけ'],
    ['要素の指定がない', '  - click: { name: 送信 }', '1番目のステップ（click）: 要素は'],
    ['要素の指定が2つある', '  - click: { text: a, css: .a }', 'どれか1つ'],
    ['一覧で取得するものがない', '  - extract: { a: { list: { css: li } } }', 'value か fields'],
    [
      '一覧の件数が 0',
      '  - extract: { a: { list: { css: li }, limit: 0, value: { css: a } } }',
      '1 以上の整数',
    ],
    ['知らないキー', '  - click: { txet: a }', '「txet」は使えません'],
    ['値を直接書いたシークレット', '  - fill: { label: ID, secret: my-id }', '環境変数名'],
    ['入力する値がない', '  - fill: { label: 検索 }', 'secret, credential, value のどれか1つ'],
    [
      '入力する値が2つある',
      '  - fill: { label: 検索, secret: WORD, value: トマト }',
      'secret, credential, value のどれか1つ',
    ],
    ['引用符のない数字の入力', '  - fill: { label: 番号, value: 007 }', '「value」を文字列で'],
    ['知らない型', '  - extract: { 日付: { css: .d, type: date } }', '「日付」: 「type」は'],
    ['別サイトへの移動', '  - goto: //evil.example/', '同じサイト'],
    ['重複したキー', '  - click:\n      css: .a\n      css: .b', '8行目: 同じキー'],
    ['引用符のない * で始まるセレクター', '  - click: { css: *.a }', '引用符で囲んで'],
    ['壊れた YAML', '  - goto: [/', 'YAML の書き方'],
  ])('%sは場所を示して断る', (_, steps, message) => {
    expect(() => parseFlow(source(steps))).toThrow(message)
  })

  it('フローに書いた値の入力は、環境変数を必要としない', () => {
    const flow = parseFlow(source('  - fill: { label: 検索, value: トマト }'))
    expect(requiredSecrets(flow)).toEqual([])
  })

  it.each(['example.com', 'file:///etc/passwd', 'https://example.com/app'])(
    'baseUrl が %s なら断る',
    (baseUrl) => {
      expect(() => parseFlow(source('  - goto: /', baseUrl))).toThrow('baseUrl')
    },
  )

  it('ファイル名に使えない id を断る', () => {
    expect(() => parseFlow(source('  - goto: /').replace('sample', '../sample'))).toThrow('「id」')
  })
})

describe('describeStep', () => {
  it.each([
    ['日本語の', '/wiki/%E3%83%88%E3%83%9E%E3%83%88', '/wiki/トマト を開く'],
    ['一部だけ読める形に直せる', '/100%/%E7%A7%98/%FF', '/100%/秘/%FF を開く'],
  ])('%sパスを読める形で示す', (_, path, text) => {
    expect(describeStep({ kind: 'goto', path })).toBe(text)
  })

  it('フローに書いた値の入力は、値も示す', () => {
    const [step] = parseFlow(source('  - fill: { label: 検索, value: トマト }')).steps
    expect(describeStep(step!)).toBe('「検索」に「トマト」と入力する')
  })

  it('環境変数の入力は、値も変数名も示さない', () => {
    const [step] = parseFlow(source('  - fill: { label: ID, secret: EXAMPLE_ID }')).steps
    expect(describeStep(step!)).toBe('「ID」に入力する')
  })
})
