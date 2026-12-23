const format = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })

export function formatDateTime(iso: string): string {
  return format.format(new Date(iso))
}
