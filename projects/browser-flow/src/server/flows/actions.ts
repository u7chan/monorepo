import { isPageUrl, normalizePageUrl } from '../../shared/page-url'
import type { PageAction, Target } from '../../shared/types'
import { isGroup, readFields } from './fields'

export const credentialPattern = /^(?!\s)[^\p{C}]{1,40}(?<!\s)$/u

export const isText = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim()

export function readTarget(value: unknown): Target | null {
  const { by, label, role, name, text, css } = Object(value)
  switch (by) {
    case 'label':
      return isText(label) ? { by, label } : null
    case 'role':
      if (!isText(role) || (name !== undefined && !isText(name))) return null
      return { by, role, ...(name !== undefined && { name }) }
    case 'text':
      return isText(text) ? { by, text } : null
    case 'css':
      return isText(css) ? { by, css } : null
    default:
      return null
  }
}

export function readLoginEnd(value: unknown): { endsLogin?: true; retriesLogin?: true } {
  const { endsLogin, retriesLogin } = Object(value)
  if (endsLogin !== true) return {}
  return { endsLogin, ...(retriesLogin === true && { retriesLogin }) }
}

function readAction(value: unknown): PageAction | null {
  const { kind, url, target: place, text, credential, fields, group } = Object(value)
  if (kind === 'goto')
    return isText(url) && isPageUrl(url) ? { kind, url: normalizePageUrl(url) } : null
  if (kind === 'extract') {
    const read = readFields(fields)
    if (!read || !isGroup(group)) return null
    return { kind, fields: read, ...(group !== undefined && { group }) }
  }
  const target = readTarget(place)
  if (!target) return null
  if (kind === 'click') return { kind, target, ...readLoginEnd(value) }
  if (kind !== 'fill') return null
  if (credential !== undefined)
    return isText(credential) && credentialPattern.test(credential)
      ? { kind, target, credential }
      : null
  return isText(text) ? { kind, target, text } : null
}

export function readActions(value: unknown): PageAction[] | null {
  if (!Array.isArray(value)) return null
  const actions = value.map(readAction)
  if (!actions.every((action) => action !== null)) return null
  const ends = actions.filter((action) => action.kind === 'click' && action.endsLogin)
  return ends.length > 1 ? null : actions
}
