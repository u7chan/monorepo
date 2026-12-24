export function formatTime(ms: number, digits = 0) {
  const step = 1_000 / 10 ** digits
  const rounded = Math.floor(Math.max(ms, 0) / step) * step
  const minutes = Math.floor(rounded / 60_000)
  const seconds = ((rounded % 60_000) / 1_000).toFixed(digits)
  return `${minutes}:${seconds.padStart(digits ? 3 + digits : 2, "0")}`
}

export function formatSigned(value: number, digits = 0) {
  const text = value.toFixed(digits)
  return Number(text) > 0 ? `+${text}` : text
}
