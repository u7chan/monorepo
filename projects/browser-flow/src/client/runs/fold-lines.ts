const shownLines = 3

type Folded = { head: string[]; folded: string[]; tail: string[] }

export function foldLines(lines: string[], keeps: 'head' | 'tail'): Folded {
  // 1 行だけ隠すことはしない: 開くボタンも 1 行を使うので、短くならない
  if (lines.length <= shownLines + 1) return { head: lines, folded: [], tail: [] }
  return keeps === 'head'
    ? { head: lines.slice(0, shownLines), folded: lines.slice(shownLines), tail: [] }
    : { head: [], folded: lines.slice(0, -shownLines), tail: lines.slice(-shownLines) }
}
