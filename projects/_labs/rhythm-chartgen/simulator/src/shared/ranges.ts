export function arrangementRanges(last: number): [number, number][] {
  const ranges: [number, number][] = []
  for (let first = 1; first <= last;) {
    const remaining = last - first + 1
    const size = remaining <= 8 ? remaining : Math.min(8, remaining - 4)
    ranges.push([first, first + size - 1])
    first += size
  }
  return ranges
}
