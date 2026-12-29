import { expect, it } from 'bun:test'
import { formatElapsed } from '../../src/client/ui/format-elapsed'

it.each([
  [-500, '0s'],
  [999, '0s'],
  [59_999, '59s'],
  [60_000, '1m 0s'],
  [121_000, '2m 1s'],
  [3_725_000, '1h 2m 5s'],
])('%d ミリ秒を %s と表す', (ms, text) => {
  expect(formatElapsed(ms)).toBe(text)
})
