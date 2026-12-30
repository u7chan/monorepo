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
  if (/[\r\n]/.test(char)) return '\\s+'
  const half = char.normalize('NFKC')
  if (!/^[!-~]$/.test(half)) return RegExp.escape(char)
  const full = String.fromCharCode(half.charCodeAt(0) + 0xfee0)
  return `[${RegExp.escape(half)}${full}]`
}

// 改行のまま探すだけにしない: 1 行の入力欄に入れると、消えるか空白に変わる
function breakForms(value: string): string[] {
  const trimmed = value.replace(/^[\r\n]+|[\r\n]+$/g, '')
  const lines = trimmed.split(/\r\n|\r|\n/)
  const changed = ['\n', '\r\n', ' ', ''].map((lineBreak) => lines.join(lineBreak))
  return [...new Set([trimmed, ...changed])]
}

function secretPatterns(value: string): { length: number; pattern: string }[] {
  const isNumber = /^\d{4,}$/.test(value.normalize('NFKC'))
  return [value, encodeURIComponent(value), ...escapeHtml(value)].map((shown) => ({
    length: shown.replace(/[\r\n]+/g, '\n').length,
    pattern: shown
      .match(/[\r\n]+|[^\r\n]/gu)!
      .map(charPattern)
      .join(isNumber && shown === value ? separator : ''),
  }))
}

export function createMask(values: string[]): (text: string) => string {
  const patterns = values.flatMap(breakForms).filter(Boolean).flatMap(secretPatterns)
  if (!patterns.length) return (text) => text
  // パターンの長さで並べない: 短い数字が先に一致し、それで始まる長い値の残りが見える
  patterns.sort((a, b) => b.length - a.length)
  const shown = new RegExp(patterns.map(({ pattern }) => pattern).join('|'), 'gu')
  return (text) => text.replace(shown, '***')
}
