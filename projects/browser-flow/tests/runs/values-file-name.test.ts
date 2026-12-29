import { describe, expect, it } from 'bun:test'
import { valuesFileName } from '../../src/client/runs/values-file-name'

describe('valuesFileName', () => {
  it('フローの名前と、取得した日時を付ける', () => {
    const at = new Date(2026, 0, 2, 3, 4, 5).toISOString()
    expect(valuesFileName('会員/ポイント', at)).toBe('会員_ポイント-20260102-030405.json')
    expect(valuesFileName(' ', at)).toBe('フロー-20260102-030405.json')
  })
})
