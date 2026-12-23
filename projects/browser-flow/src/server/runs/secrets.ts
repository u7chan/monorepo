import { requiredSecrets, type Flow } from '../flows/definition'

export type Secrets = Record<string, string | undefined>

function escapeHtml(value: string): string[] {
  const text = value.replaceAll('&', '&amp;')
  const attribute = text.replaceAll('"', '&quot;')
  return [text, attribute].flatMap((escaped) => [
    escaped,
    escaped.replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
  ])
}

export function flowMask(flow: Flow, secrets: Secrets) {
  const values = requiredSecrets(flow).flatMap((name) => secrets[name] ?? [])
  return (text: string) => maskSecrets(text, values)
}

export function maskSecrets(text: string, values: string[]): string {
  return values
    .flatMap((value) => [value, encodeURIComponent(value), ...escapeHtml(value)])
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .reduce((masked, value) => masked.replaceAll(value, '***'), text)
}
