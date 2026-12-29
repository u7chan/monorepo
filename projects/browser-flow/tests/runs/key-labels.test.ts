import { describe, expect, it } from 'bun:test'
import { labelsOf, placeLabels } from '../../src/client/runs/key-labels'
import type { Box } from '../../src/shared/types'

const box = { x: 0, y: 0, width: 10, height: 10 }

describe('labelsOf', () => {
  it('同じキーの印が複数あっても、名前は最初の印にだけ付ける', () => {
    const first = { ...box, key: ['記事', 'タグ'] }
    const marks = [{ ...box, key: ['記事'] }, first, { ...box, x: 20, key: ['記事', 'タグ'] }]
    const labels = labelsOf(marks)
    expect(labels.map(({ text }) => text)).toEqual(['記事', 'タグ'])
    expect(labels[1]!.mark).toBe(first)
  })

  it('別の一覧に同じ名前の項目があれば、一覧の名前も付ける', () => {
    const marks = [
      ['a', 'title'],
      ['b', 'title'],
      ['b', 'source'],
    ].map((key) => ({ ...box, key }))
    expect(labelsOf(marks).map(({ text }) => text)).toEqual(['a.title', 'b.title', 'source'])
  })

  it('短くした名前にドットがあっても、つないだ名前と区別する', () => {
    const marks = [
      ['user', 'name'],
      ['user', 'items', 'name'],
      ['user', 'user.name'],
    ].map((key) => ({ ...box, key }))
    expect(labelsOf(marks).map(({ text }) => text)).toEqual([
      'user.name',
      'user.items.name',
      'user\\.name',
    ])
  })

  it('キーの記録がない印には、名前を付けない', () => {
    expect(labelsOf([box])).toEqual([])
  })
})

describe('placeLabels', () => {
  const area = { width: 340, height: 190 }
  const size = { width: 60, height: 18 }
  const isApart = (a: Box, b: Box) =>
    a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y

  it('行の中に空きがあれば、隣の項目の印を隠さない', () => {
    const row = { x: 20, y: 20, width: 300, height: 60 }
    const item = { x: 20, y: 35, width: 60, height: 16 }
    const next = { x: 20, y: 55, width: 60, height: 16 }
    const [label] = placeLabels([{ mark: item, size }], [row, item, next], area)
    expect(isApart(label!, item) && isApart(label!, next)).toBe(true)
  })

  it('印が 60 個並んでいても、重ならずに置く', () => {
    const wide = { width: 1280, height: 720 }
    const marks = Array.from({ length: 60 }, (_, index) => ({
      x: index * 20,
      y: 10,
      width: 18,
      height: 16,
    }))
    const placed = placeLabels(
      marks.map((mark) => ({ mark, size })),
      marks,
      wide,
    )
    const isFree = (label: Box, index: number) =>
      placed.slice(index + 1).every((other) => isApart(label, other))
    expect(placed.every(isFree)).toBe(true)
  })

  it.each([
    ['左上の端', { x: 0, y: 0 }],
    ['右下の端', { x: 330, y: 184 }],
  ])('%sに印が集まっていても、写真の中に重ならずに置く', (_, corner) => {
    const marks = Array.from({ length: 8 }, () => ({ ...corner, width: 10, height: 6 }))
    const placed = placeLabels(
      marks.map((mark) => ({ mark, size })),
      marks,
      area,
    )
    for (const [index, label] of placed.entries()) {
      expect(label.x).toBeGreaterThanOrEqual(0)
      expect(label.y).toBeGreaterThanOrEqual(0)
      expect(label.x + label.width).toBeLessThanOrEqual(area.width)
      expect(label.y + label.height).toBeLessThanOrEqual(area.height)
      expect(placed.slice(index + 1).every((other) => isApart(label, other))).toBe(true)
    }
  })
})
