export function formatTime(ms: number, digits = 0) {
  const step = 1_000 / 10 ** digits
  const rounded = Math.floor(Math.max(ms, 0) / step) * step
  const minutes = Math.floor(rounded / 60_000)
  const seconds = ((rounded % 60_000) / 1_000).toFixed(digits)
  return `${minutes}:${seconds.padStart(digits ? 3 + digits : 2, "0")}`
}

export function formatElapsed(ms: number) {
  const totalTenths = Math.floor(Math.max(ms, 0) / 100)
  const tenths = totalTenths % 10
  const totalSeconds = Math.floor(totalTenths / 10)
  if (totalSeconds < 60) return `${totalSeconds}.${tenths}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = String(totalSeconds % 60).padStart(2, "0")
  return `${minutes}m${seconds}.${tenths}s`
}

export function formatSigned(value: number, digits = 0) {
  const text = value.toFixed(digits)
  return Number(text) > 0 ? `+${text}` : text
}

export function discardWarning(unsaved: number, interrupted: boolean) {
  const lost = [
    unsaved > 0 ? `保存していないアレンジ${unsaved}件` : "",
    interrupted ? "途中の生成" : "",
  ].filter(Boolean)
  return lost.length > 0 ? `${lost.join("と")}が消えます。` : undefined
}

export function chartFileName(song: string, mode: string) {
  return `${song} - ${mode}.json`.replace(/[\\/:*?"<>|]/g, "_")
}
