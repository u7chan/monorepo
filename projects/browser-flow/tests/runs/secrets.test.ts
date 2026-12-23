import { describe, expect, it } from 'bun:test'
import { maskSecrets } from '../../src/server/runs/secrets'

describe('maskSecrets', () => {
  it.each([
    ['そのまま', 'a&b"<c>'],
    ['URL', 'a%26b%22%3Cc%3E'],
    ['HTML の文字', 'a&amp;b"&lt;c&gt;'],
    ['HTML の属性', 'a&amp;b&quot;<c>'],
    ['< と > も置き換えた HTML の属性', 'a&amp;b&quot;&lt;c&gt;'],
  ])('%sの形で現れたシークレットを伏せる', (_, text) => {
    expect(maskSecrets(`[${text}]`, ['a&b"<c>'])).toBe('[***]')
  })

  it('桁区切りの付いた数字のシークレットを伏せる', () => {
    expect(maskSecrets('会員番号 12,345,678', ['12345678'])).toBe('会員番号 ***')
  })
})
