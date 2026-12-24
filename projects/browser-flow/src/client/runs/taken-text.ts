import type { Value, Values } from '../../shared/types'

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

const flatten = (value: Values[string] | null): Value[] => {
  if (value === null) return []
  if (Array.isArray(value))
    return value.flatMap((item) =>
      item !== null && typeof item === 'object'
        ? Object.values(item).flatMap(flatten)
        : flatten(item),
    )
  return [value]
}

export function splitTakenText(html: string, values: Values): HtmlPart[] {
  const taken = Object.values(values).flatMap(flatten)
  const isTaken = (part: string) => {
    const text = decode(part.replace(/…$/, ''))
    return (
      compact(text) !== '' &&
      taken.some((value) =>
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
