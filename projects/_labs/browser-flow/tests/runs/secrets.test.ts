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
})
