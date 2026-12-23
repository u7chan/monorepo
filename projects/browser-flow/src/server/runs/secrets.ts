import type { Credentials } from '../credentials/credentials'
import { requiredCredentials, requiredSecrets, type Flow } from '../flows/definition'

export type Secrets = Record<string, string | undefined>

function escapeHtml(value: string): string[] {
  const text = value.replaceAll('&', '&amp;')
  const attribute = text.replaceAll('"', '&quot;')
  return [text, attribute].flatMap((escaped) => [
    escaped,
    escaped.replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
  ])
}

const separator = '[,，\\s\\-－]?'

function charPattern(char: string): string {
  const half = char.normalize('NFKC')
  if (!/^[!-~]$/.test(half)) return RegExp.escape(char)
  const full = String.fromCharCode(half.charCodeAt(0) + 0xfee0)
  return `[${RegExp.escape(half)}${full}]`
}

function secretPatterns(value: string): { length: number; pattern: string }[] {
  const isNumber = /^\d{4,}$/.test(value.normalize('NFKC'))
  return [value, encodeURIComponent(value), ...escapeHtml(value)].map((shown) => ({
    length: shown.length,
    pattern: [...shown].map(charPattern).join(isNumber && shown === value ? separator : ''),
  }))
}

export function flowMask(flow: Flow, secrets: Secrets, credentials: Credentials) {
  const values = [
    ...requiredSecrets(flow).map((name) => secrets[name]),
    ...requiredCredentials(flow).map((name) => credentials.get(name)),
  ].filter((value) => value !== undefined)
  return createMask(values)
}

export function createMask(values: string[]): (text: string) => string {
  const patterns = values.filter(Boolean).flatMap(secretPatterns)
  if (!patterns.length) return (text) => text
  // パターンの長さで並べない: 短い数字が先に一致し、それで始まる長い値の残りが見える
  patterns.sort((a, b) => b.length - a.length)
  const shown = new RegExp(patterns.map(({ pattern }) => pattern).join('|'), 'gu')
  return (text) => text.replace(shown, '***')
}
