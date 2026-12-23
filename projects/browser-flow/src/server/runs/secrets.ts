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

export function flowMask(flow: Flow, secrets: Secrets, credentials: Credentials) {
  const values = [
    ...requiredSecrets(flow).map((name) => secrets[name]),
    ...requiredCredentials(flow).map((name) => credentials.get(name)),
  ].filter((value) => value !== undefined)
  return (text: string) => maskSecrets(text, values)
}

export function maskSecrets(text: string, values: string[]): string {
  return values
    .flatMap((value) => [value, encodeURIComponent(value), ...escapeHtml(value)])
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .reduce((masked, value) => masked.replaceAll(value, '***'), text)
}
