export function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined
  const sorted = values.toSorted((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export function summarize(values: number[]): string {
  const middle = median(values)
  if (middle === undefined) return 'not measurable'
  return `median ${Math.round(middle)}ms  max ${Math.round(Math.max(...values))}ms`
}
