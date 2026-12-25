import { describe, expect, test } from 'bun:test'
import { SAMPLE_REPLY } from '../../server/reply'
import { parseBlocks, parseInline } from './parse-markdown'

const withoutRaw = (source: string) => parseBlocks(source).map(({ raw: _, ...block }) => block)

describe('parseBlocks', () => {
  test('見出し・段落・区切り線を分ける', () => {
    expect(withoutRaw('## title\n\nfirst\nsecond\n---')).toEqual([
      { type: 'heading', level: 2, text: 'title' },
      { type: 'paragraph', text: 'first\nsecond' },
      { type: 'rule' },
    ])
  })

  test('箇条書きと番号付きリストを分け、番号付きは開始番号を保つ', () => {
    expect(withoutRaw('- a\n- b\n3. c\n4. d')).toEqual([
      { type: 'list', ordered: false, start: 1, items: ['a', 'b'] },
      { type: 'list', ordered: true, start: 3, items: ['c', 'd'] },
    ])
  })

  test('コードフェンス内の記号は Markdown として扱わない', () => {
    expect(withoutRaw('```ts\n# not heading\n\n- not list\n```\nafter')).toEqual([
      { type: 'code', text: '# not heading\n\n- not list' },
      { type: 'paragraph', text: 'after' },
    ])
  })

  test('閉じていないコードフェンスは末尾までコードになる', () => {
    expect(withoutRaw('```\nconst a = 1')).toEqual([{ type: 'code', text: 'const a = 1' }])
  })

  test('区切り行のあるパイプ行は表になる', () => {
    expect(withoutRaw('| a | b |\n| --- | --- |\n| 1 | 2 |')).toEqual([
      { type: 'table', header: ['a', 'b'], rows: [['1', '2']] },
    ])
  })

  test('区切り行が届く前のパイプ行は段落のまま', () => {
    expect(withoutRaw('| a | b |')).toEqual([{ type: 'paragraph', text: '| a | b |' }])
  })

  test('引用の連続行をまとめる', () => {
    expect(withoutRaw('> a\n> b')).toEqual([{ type: 'quote', text: 'a\nb' }])
  })

  test('返答のどの途中まででも解析でき、末尾の 2 ブロックより前の raw は変わらない', () => {
    const complete = parseBlocks(SAMPLE_REPLY).map((block) => block.raw)
    for (let length = 0; length <= SAMPLE_REPLY.length; length++) {
      const finished = parseBlocks(SAMPLE_REPLY.slice(0, length)).slice(0, -2)
      expect(finished.map((block) => block.raw)).toEqual(complete.slice(0, finished.length))
    }
  })
})

describe('parseInline', () => {
  test('コード・太字・斜体・リンクを読み取る', () => {
    expect(parseInline('a `b` **c `d`** *e* [f](https://example.com/)')).toEqual([
      'a ',
      { type: 'code', text: 'b' },
      ' ',
      { type: 'strong', children: ['c ', { type: 'code', text: 'd' }] },
      ' ',
      { type: 'em', children: ['e'] },
      ' ',
      { type: 'link', href: 'https://example.com/', children: ['f'] },
    ])
  })

  test('http(s) 以外のリンクは文字のまま残す', () => {
    expect(parseInline('[x](javascript:void0)')).toEqual(['[x](javascript:void0)'])
  })

  test('閉じていない記号は文字のまま残す', () => {
    expect(parseInline('**a `b')).toEqual(['**a `b'])
  })

  test('HTML タグは解釈せず文字列にする', () => {
    expect(parseInline('<img src=x>')).toEqual(['<img src=x>'])
  })
})
