import { describe, expect, it } from 'bun:test'
import { summarizeLists } from '../../src/client/editor/test-run-store'

describe('summarizeLists', () => {
  it('一覧ごとに件数と、空の項目の数を数える', () => {
    expect(
      summarizeLists({
        ポイント: '1',
        items: [
          { title: 'a', place: null, tags: [] },
          { title: 'b', place: '', tags: ['x'] },
        ],
        topics: ['a', null],
        user: { name: 'a', scores: ['1'] },
      }),
    ).toEqual([
      {
        name: 'items',
        count: 2,
        missing: [
          { name: 'place', count: 2 },
          { name: 'tags', count: 1 },
        ],
      },
      { name: 'topics', count: 2, missing: [{ name: '', count: 1 }] },
      { name: 'user.scores', count: 1, missing: [] },
    ])
  })
})
