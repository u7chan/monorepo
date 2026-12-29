import { describe, expect, it } from 'bun:test'
import {
  describeStep,
  describeSteps,
  parseFlow,
  requiredCredentials,
  stepsOf,
} from '../../src/server/flows/definition'
import { takesOf } from '../../src/shared/fields'
import type { PageAction } from '../../src/shared/types'

const fill = { kind: 'fill', target: { by: 'label', label: 'ID' }, credential: '会員 ID' }
const click = { kind: 'click', target: { by: 'role', role: 'button', name: 'ログイン' } }
const flow = {
  url: 'https://example.com/login',
  name: '例',
  description: '例の説明',
  actions: [fill, click],
  fields: [{ name: 'ポイント', css: '.point' }],
  screenshots: false,
}
const parse = (extra: object = {}) => parseFlow(JSON.stringify({ ...flow, ...extra }))
const listOf = (list: object) => ({ fields: [{ name: 'a', css: 'li', list }] })

describe('parseFlow', () => {
  it('保存した内容をそのまま読み込む', () => {
    const parsed = parse()
    expect(parsed as unknown).toEqual(flow)
    expect(stepsOf(parsed).map(({ kind }) => kind)).toEqual(['goto', 'fill', 'click', 'extract'])
    expect(requiredCredentials(parsed.actions)).toEqual(['会員 ID'])
  })

  it('省いた説明と画面の設定を補い、前後の空白と URL の表記を整える', () => {
    const rest = { description: undefined, screenshots: undefined }
    expect(parse({ ...rest, name: ' 例 ', url: 'HTTPS://EXAMPLE.com/x/../login' })).toMatchObject({
      url: 'https://example.com/login',
      name: '例',
      description: '',
      screenshots: true,
    })
  })

  it.each<[string, object, string]>([
    ['http でない URL', { url: 'file:///etc/passwd' }, 'http://'],
    ['URL でないもの', { url: 'example.com' }, 'http://'],
    ['値のないもの', { fields: [] }, '正しくありません'],
    ['名前の重なった値', { fields: [1, 2].map(() => ({ name: 'a', css: 'p' })) }, '重なって'],
    [
      '名前の重なった項目',
      listOf({ limit: null, cells: [1, 2].map(() => ({ name: 'b', css: 'b' })) }),
      '重なって',
    ],
    [
      '飛ばす件数が正しくない一覧',
      listOf({ skip: -1, limit: null, cells: [{ name: 'b', css: 'b' }] }),
      '正しくありません',
    ],
    ['件数が 0 の一覧', listOf({ limit: 0, cells: [{ name: 'b', css: 'b' }] }), '正しくありません'],
    ['知らない操作', { actions: [{ ...click, kind: 'press' }] }, '正しくありません'],
    ['場所のない操作', { actions: [{ kind: 'click', target: { by: 'id' } }] }, '正しくありません'],
    [
      '使えない名前のシークレット',
      { actions: [{ ...fill, credential: 'a'.repeat(41) }] },
      '正しくありません',
    ],
  ])('%sを断る', (_, extra, message) => {
    expect(() => parse(extra)).toThrow(message)
  })

  it('途中でだけ値を取得するフローも読み込み、最後の取得は手順に入れない', () => {
    const take = { kind: 'extract', fields: [{ name: 'ランク', css: '.rank' }] }
    const parsed = parse({ actions: [take, click], fields: [] })
    expect(stepsOf(parsed).map(({ kind }) => kind)).toEqual(['goto', 'extract', 'click'])
    expect(parsed.actions as unknown).toEqual([take, click])
  })

  it.each<[string, object[], string]>([
    ['空の', [], '正しくありません'],
    ['名前のない', [{ name: ' ', css: 'p' }], '正しくありません'],
    ['最後と名前の重なった', [{ name: 'ポイント', css: 'p' }], '重なって'],
  ])('%s途中の取得を断る', (_, fields, message) => {
    expect(() => parse({ actions: [{ kind: 'extract', fields }] })).toThrow(message)
  })

  describe('オブジェクトへのまとめ', () => {
    const takeOf = (group: string | undefined, name: string) => ({
      kind: 'extract',
      fields: [{ name, css: 'p' }],
      group,
    })

    it('同じキーの手順と、別のキーの同じ名前を受け付け、空白を除く', () => {
      const actions = [takeOf(' user ', 'name'), takeOf('user', 'id'), takeOf('shop', 'name')]
      const parsed = parse({ actions, group: 'user' })
      expect(takesOf(parsed).map(({ group }) => group)).toEqual(['user', 'user', 'shop', 'user'])
      expect(describeStep(stepsOf(parsed).at(-1)!)).toBe('「user」に「ポイント」を取得する')
    })

    it.each<[string, object[], unknown, string]>([
      ['同じキーの中で名前が重なる', [takeOf('user', 'ポイント')], 'user', '重なって'],
      ['キーと直下の名前が重なる', [takeOf('ポイント', 'a')], undefined, '重なって'],
      ['キーが空の', [], ' ', '正しくありません'],
      ['キーが文字でない', [], 1, '正しくありません'],
    ])('%sものを断る', (_, actions, group, message) => {
      expect(() => parse({ actions, group })).toThrow(message)
    })
  })

  it('途中で開く URL の表記を整え、手順では別のサイトのときだけサイト名も示す', () => {
    const urls = ['HTTPS://user:pass@EXAMPLE.com/a', 'https://other.example/b']
    const parsed = parse({ actions: urls.map((url) => ({ kind: 'goto', url })) })
    expect(parsed.actions).toEqual([
      { kind: 'goto', url: 'https://example.com/a' },
      { kind: 'goto', url: 'https://other.example/b' },
    ])
    expect(describeSteps(parsed).slice(0, 3)).toEqual([
      '/login を開く',
      '/a を開く',
      'https://other.example/b を開く',
    ])
  })

  it.each(['file:///etc/passwd', 'javascript:alert(1)', '/mypage', ''])(
    '途中で開く URL が「%s」なら断る',
    (url) => {
      expect(() => parse({ actions: [{ kind: 'goto', url }] })).toThrow('正しくありません')
    },
  )

  it('JSON でないものを断る', () => {
    expect(() => parseFlow('id: sample')).toThrow('JSON を読めません')
  })
})

describe('describeStep', () => {
  it.each([
    ['日本語の', '/wiki/%E3%83%88%E3%83%9E%E3%83%88', '/wiki/トマト を開く'],
    ['一部だけ読める形に直せる', '/100%/%E7%A7%98/%FF', '/100%/秘/%FF を開く'],
    ['検索の付いた', '/a?q=%E7%A7%98#b', '/a?q=秘#b を開く'],
  ])('%sパスを読める形で示す', (_, path, text) => {
    expect(describeStep({ kind: 'goto', url: `https://example.com${path}` })).toBe(text)
  })

  it('入力する文字は示し、シークレットは名前だけを示す', () => {
    const typed: PageAction = { kind: 'fill', target: { by: 'label', label: '検索' }, text: '梨' }
    expect(describeStep(typed)).toBe('「検索」に「梨」と入力する')
    expect(describeStep(fill as PageAction)).toBe('「ID」にシークレット「会員 ID」を入力する')
  })
})
