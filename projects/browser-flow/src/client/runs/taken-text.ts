import { imageName } from '../../shared/image-name'
import type { Values } from '../../shared/types'

export type HtmlPart = { text: string; isTaken: boolean }

const compact = (text: string) => text.normalize('NFKC').replace(/\s+/g, '')

function decode(html: string) {
  return html
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

type Nested = string | null | Nested[] | { [name: string]: Nested }

const flatten = (value: Nested): string[] => {
  if (value === null) return []
  return typeof value === 'object' ? Object.values(value).flatMap(flatten) : [value]
}

function splitImage(tag: string, taken: string[]): HtmlPart[] {
  const src = /^<img\b[^>]*?\ssrc="([^"]*)/.exec(tag)
  const name = src ? imageName(URL.parse(decode(src[1]!), 'https://localhost')?.href ?? '') : ''
  const at = name && taken.includes(name) ? src![0].lastIndexOf(name) : -1
  if (at < 0) return [{ text: tag, isTaken: false }]
  return [
    { text: tag.slice(0, at), isTaken: false },
    { text: name, isTaken: true },
    { text: tag.slice(at + name.length), isTaken: false },
  ]
}

export function splitTakenText(html: string, values: Values): HtmlPart[] {
  const taken = Object.values(values).flatMap(flatten)
  const isTaken = (part: string) => {
    const text = decode(part.replace(/…$/, ''))
    return compact(text) !== '' && taken.some((value) => compact(value).includes(compact(text)))
  }
  return html
    .split(/(<!--[\s\S]*?(?:-->|$)|<[^>]*(?:>|$))/)
    .filter(Boolean)
    .flatMap((text) =>
      text.startsWith('<') ? splitImage(text, taken) : [{ text, isTaken: isTaken(text) }],
    )
}
