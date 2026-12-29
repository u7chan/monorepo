import type { Values } from '../../src/shared/types'
import { describe, expect, it } from 'bun:test'
import { splitTakenText } from '../../src/client/runs/taken-text'

const taken = (html: string, values: Values) =>
  splitTakenText(html, values)
    .filter(({ isTaken }) => isTaken)
    .map(({ text }) => text)

describe('splitTakenText', () => {
  it.each([
    ['そのままの文字', '<b>ゴールド</b>', 'ゴールド', ['ゴールド']],
    ['子要素に分かれた文字', '<p>128<small>円</small></p>', '128円', ['128', '円']],
    ['記号', '<p>A &amp; B</p>', 'A & B', ['A &amp; B']],
    ['改行や空白の違い', '<p>\n  1 行目\n</p>', '1 行目', ['\n  1 行目\n']],
    ['途中で切れた HTML', '<p>長い文…', '長い文章', ['長い文…']],
  ])('%sを、取り出した文字とみなす', (_, html, value, expected) => {
    expect(taken(html, { 値: value })).toEqual(expected)
  })

  it.each([
    ['隠れた文字', '<p><s hidden>999円</s>106円</p>', '106円', ['106円']],
    ['スタイル', '<p><style>.a{}</style>106円</p>', '106円', ['106円']],
    ['コメント', '<p><!-- a > b -->106円</p>', '106円', ['106円']],
    ['タグの間の空白', '<p> <b>106円</b> </p>', '106円', ['106円']],
  ])('%sは、取り出した文字とみなさない', (_, html, value, expected) => {
    expect(taken(html, { 値: value })).toEqual(expected)
  })

  it('画像は、ファイル名だけを取り出した文字とみなす', () => {
    const html = '<img class="ap" src="/img/ap.png?ver=1"><img src="/img/back.png">'
    expect(taken(html, { 値: 'ap' })).toEqual(['ap'])
    const parts = splitTakenText(html, { 値: 'ap' })
    expect(parts.map(({ text }) => text).join('')).toBe(html)
  })

  it.each([
    ['同じ名前がクエリーにもある', '<img src="/gold.png?q=gold">', 'gold', '<img src="/'],
    ['符号化した', '<img src="/%E9%87%91.png">', '金', '<img src="/'],
    [
      'srcset から選ばれた',
      '<img src="/a.png" srcset="/b.png 1x, /c.png 2x">',
      'c',
      '<img src="/a.png" srcset="/b.png 1x, /',
    ],
  ])('%s画像でも、元のファイル名の位置を示す', (_, html, value, before) => {
    const parts = splitTakenText(html, { 値: value })
    const at = parts.findIndex(({ isTaken }) => isTaken)
    expect(
      parts
        .slice(0, at)
        .map(({ text }) => text)
        .join(''),
    ).toBe(before)
    expect(parts.map(({ text }) => text).join('')).toBe(html)
  })

  it('分けても元の HTML を失わない', () => {
    const html = '<p class="a"><!-- x --> 106円<b>税込</b>…'
    const parts = splitTakenText(html, { 値: '106円' })
    expect(parts.map(({ text }) => text).join('')).toBe(html)
  })

  it('一覧の中の値も、取得した文字として示す', () => {
    expect(taken('<b>トマト</b>', { a: ['トマト'] })).toEqual(['トマト'])
    expect(taken('<b>128円</b>', { a: [{ b: null, c: '128円' }] })).toEqual(['128円'])
  })
})
