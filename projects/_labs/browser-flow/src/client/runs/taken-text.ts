import type { Values } from '../../shared/types'

export type HtmlPart = { text: string; isTaken: boolean }

const compact = (text: string) => text.normalize('NFKC').replace(/\s+/g, '')
const digits = (text: string) => compact(text).replace(/[^\d.]/g, '')

function decode(html: string) {
  return html
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

export function splitTakenText(html: string, values: Values): HtmlPart[] {
  const isTaken = (part: string) => {
    const text = decode(part.replace(/…$/, ''))
    return (
      compact(text) !== '' &&
      Object.values(values).some((value) =>
        typeof value === 'number'
          ? digits(text) !== '' && Number(digits(text)) === Math.abs(value)
          : compact(value).includes(compact(text)),
      )
    )
  }
  return html
    .split(/(<!--[\s\S]*?(?:-->|$)|<[^>]*(?:>|$))/)
    .filter(Boolean)
    .map((text) => ({ text, isTaken: !text.startsWith('<') && isTaken(text) }))
}
