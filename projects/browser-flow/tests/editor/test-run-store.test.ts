import { describe, expect, it } from 'bun:test'
import { summarizeLists } from '../../src/client/editor/test-run-store'

describe('summarizeLists', () => {
  it('ドットを含む名前と、オブジェクトの中の名前を区別する', () => {
    const lists = summarizeLists({ 'user.items': ['a'], user: { items: ['a', 'b'] } })
    expect(lists.map(({ name, count }) => [name, count])).toEqual([
      ['user\\.items', 1],
      ['user.items', 2],
    ])
  })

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
