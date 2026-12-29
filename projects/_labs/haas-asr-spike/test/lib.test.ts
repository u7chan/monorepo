import { expect, test } from 'bun:test'
import { join, wav } from '../src/audio'
import { errors, normalize } from '../src/cer'
import { median, summarize } from '../src/stats'

test('句読点・空白・全角半角の違いは誤りに数えない', () => {
  expect(normalize('ＡＩは、 便利 です。')).toBe('aiは便利です')
  expect(errors('ＡＩは、便利です。', 'AIは便利です').cost).toBe(0)
})

test('置換・挿入・欠落を編集距離に数え、欠落は別にも数える', () => {
  expect(errors('あいう', 'あえう')).toEqual({ cost: 1, deletions: 0, length: 3 })
  expect(errors('あいう', 'あいうえ')).toEqual({ cost: 1, deletions: 0, length: 3 })
  expect(errors('あいう', 'あう')).toEqual({ cost: 1, deletions: 1, length: 3 })
  expect(errors('あいう', '')).toEqual({ cost: 3, deletions: 3, length: 3 })
})

test('WAV はヘッダーに PCM の長さとレートを持つ', () => {
  const view = new DataView(wav(new Int16Array([1, -1]), 16000).buffer)
  expect(view.getUint32(24, true)).toBe(16000)
  expect(view.getUint32(40, true)).toBe(4)
  expect(view.getInt16(46, true)).toBe(-1)
})

test('連結は各クリップの後に無音を入れる', () => {
  expect([...join([new Int16Array([1]), new Int16Array([2])], 1, 2)]).toEqual([1, 0, 0, 2, 0, 0])
})

test('中央値は偶数件なら中央 2 値の平均、0 件なら計測不能になる', () => {
  expect(median([500, 100, 400, 200])).toBe(300)
  expect(median([300, 100, 200])).toBe(200)
  expect(summarize([500, 100, 400, 200])).toBe('median 300ms  max 500ms')
  expect(summarize([])).toBe('not measurable')
})
