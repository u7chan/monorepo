import type { StepDetail } from '../../shared/types'

const shownLines = 3

type Folded = { head: StepDetail[]; folded: StepDetail[]; tail: StepDetail[] }

export function foldLines(lines: StepDetail[], keeps: 'head' | 'tail'): Folded {
  // 1 行だけ隠すことはしない: 開くボタンも 1 行を使うので、短くならない
  if (lines.length <= shownLines + 1) return { head: lines, folded: [], tail: [] }
  if (keeps === 'tail')
    return { head: [], folded: lines.slice(0, -shownLines), tail: lines.slice(-shownLines) }
  // 1 件の途中では切らない: 同じ件の項目が、開くボタンの前後に分かれてしまう
  const firstRow = lines.findIndex((line) => typeof line !== 'string' && line.row !== undefined)
  const end = firstRow > 0 ? Math.min(shownLines, firstRow) : shownLines
  return { head: lines.slice(0, end), folded: lines.slice(end), tail: [] }
}
