export const normalize = (text: string) =>
  text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\p{Z}\s]/gu, '')

export function errors(reference: string, hypothesis: string) {
  const ref = [...normalize(reference)]
  const hyp = [...normalize(hypothesis)]
  type Cell = { cost: number; deletions: number }
  let previous: Cell[] = Array.from({ length: hyp.length + 1 }, (_, j) => ({ cost: j, deletions: 0 }))
  for (let i = 1; i <= ref.length; i++) {
    const row: Cell[] = [{ cost: i, deletions: i }]
    for (let j = 1; j <= hyp.length; j++) {
      const substitute = previous[j - 1]
      const remove = previous[j]
      const insert = row[j - 1]
      const cost = substitute.cost + (ref[i - 1] === hyp[j - 1] ? 0 : 1)
      if (cost <= remove.cost + 1 && cost <= insert.cost + 1) {
        row.push({ cost, deletions: substitute.deletions })
      } else if (remove.cost <= insert.cost) {
        row.push({ cost: remove.cost + 1, deletions: remove.deletions + 1 })
      } else {
        row.push({ cost: insert.cost + 1, deletions: insert.deletions })
      }
    }
    previous = row
  }
  return { ...previous[hyp.length], length: ref.length }
}
