import { describe, expect, it } from 'bun:test'
import { createMask } from '../../src/server/runs/secrets'

describe('createMask', () => {
  it.each([
    ['そのまま', 'a&b"<c>'],
    ['URL', 'a%26b%22%3Cc%3E'],
    ['HTML の文字', 'a&amp;b"&lt;c&gt;'],
    ['HTML の属性', 'a&amp;b&quot;<c>'],
    ['< と > も置き換えた HTML の属性', 'a&amp;b&quot;&lt;c&gt;'],
  ])('%sの形で現れたシークレットを伏せる', (_, text) => {
    expect(createMask(['a&b"<c>'])(`[${text}]`)).toBe('[***]')
  })

  it.each([
    ['桁区切りの付いた', '12345678', '12,345,678'],
    ['ハイフンの入った', '09012345678', '090-1234-5678'],
    ['全角の', '00123456', '００１２３４５６'],
    ['全角で桁区切りの付いた', '12345678', '１２，３４５，６７８'],
    ['全角で登録し、半角で出た', '１２３４５６７８', '12345678'],
  ])('%s数字のシークレットを伏せる', (_, secret, text) => {
    expect(createMask([secret])(`番号 ${text} です`)).toBe('番号 *** です')
  })

  it('全角で出た英字と記号のシークレットを伏せる', () => {
    expect(createMask(['demo-user'])('ＩＤ ｄｅｍｏ－ｕｓｅｒ')).toBe('ＩＤ ***')
  })

  it.each([
    ['textarea', 'demo+\nuser'],
    ['1 行の入力欄', 'demo+ user'],
    ['改行を消した欄', 'demo+user'],
  ])('改行を含むシークレットを、%sに出た形でも、その URL の形でも伏せる', (_, text) => {
    const mask = createMask(['demo+\r\nuser\n'])
    expect(mask(`[${text}]`)).toBe('[***]')
    expect(mask(`[${encodeURIComponent(text)}]`)).toBe('[***]')
  })

  it.each(['demo\ruser', 'demo\r\nuser\nend'])(
    '改行コードが変わらずに出たシークレットを、その URL の形でも伏せる: %j',
    (secret) => {
      const mask = createMask([secret])
      expect(mask(secret)).toBe('***')
      expect(mask(encodeURIComponent(secret))).toBe('***')
    },
  )

  it.each(['demouserX', 'demo userX', 'demo\nuserX'])(
    '改行を含むシークレットと途中まで同じ、長いシークレットを残さず伏せる: %j',
    (longer) => {
      expect(createMask(['demo\r\nuser', longer])(longer)).toBe('***')
      expect(createMask([longer, 'demo\r\nuser'])(longer)).toBe('***')
    },
  )

  it('長いシークレットを先に伏せ、関係のない文字は残す', () => {
    const mask = createMask(['1234', '1234-abc', ''])
    expect(mask('1234-abc / 1234 / 12 / 12,480 pt')).toBe('*** / *** / 12 / 12,480 pt')
  })
})
