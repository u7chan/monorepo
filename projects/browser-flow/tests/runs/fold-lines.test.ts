import { describe, expect, it } from 'bun:test'
import { foldLines } from '../../src/client/runs/fold-lines'

describe('foldLines', () => {
  it('4 行までは折りたたまない', () => {
    const lines = ['1', '2', '3', '4']
    expect(foldLines(lines, 'head')).toEqual({ head: lines, folded: [], tail: [] })
    expect(foldLines(lines, 'tail')).toEqual({ head: lines, folded: [], tail: [] })
  })

  it('5 行からは、残す側の 3 行以外を折りたたむ', () => {
    const lines = ['1', '2', '3', '4', '5']
    expect(foldLines(lines, 'head')).toEqual({
      head: ['1', '2', '3'],
      folded: ['4', '5'],
      tail: [],
    })
    expect(foldLines(lines, 'tail')).toEqual({
      head: [],
      folded: ['1', '2'],
      tail: ['3', '4', '5'],
    })
  })

  it('一覧の 1 件の途中では切らない', () => {
    const rows = [1, 1, 2, 2].map((row) => ({ key: 'a', row, source: 'x' }))
    expect(foldLines(['1', '2', ...rows], 'head')).toEqual({
      head: ['1', '2'],
      folded: rows,
      tail: [],
    })
  })
})
