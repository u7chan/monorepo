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

function findName(tag: string, taken: string[]): { start: number; end: number } | undefined {
  for (const { 1: attribute, 2: value = '', index, 0: all } of tag.matchAll(
    /\s(src|srcset)="([^"]*)/g,
  )) {
    const from = index + all.length - value.length
    const urls = attribute === 'src' ? /.+/g : /[^\s,]+/g
    for (const { 0: url, index: at } of value.matchAll(urls)) {
      const path = url.replace(/[?#].*$/, '')
      const file = path.slice(path.lastIndexOf('/') + 1)
      const name = imageName(URL.parse(decode(file), 'https://localhost')?.href ?? '')
      if (!name || !taken.includes(name)) continue
      const start = from + at + path.length - file.length
      return { start, end: start + file.replace(/\.[^.]+$/, '').length }
    }
  }
}

function splitImage(tag: string, taken: string[]): HtmlPart[] {
  const found = tag.startsWith('<img') ? findName(tag, taken) : undefined
  if (!found) return [{ text: tag, isTaken: false }]
  return [
    { text: tag.slice(0, found.start), isTaken: false },
    { text: tag.slice(found.start, found.end), isTaken: true },
    { text: tag.slice(found.end), isTaken: false },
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
