export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  if (hours) return `${hours}h ${minutes % 60}m ${seconds % 60}s`
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`
}
