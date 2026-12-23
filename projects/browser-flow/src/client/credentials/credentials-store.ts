import { signal } from 'hono/jsx/signal'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'
import { flowList, loadFlows } from '../flows/flows-store'

type Managing = {
  owner: string | null
  origin: string
  prepareOwner?: () => Promise<string | null>
  onSaved?: (name: string) => void
}

export const managing = signal<Managing | null>(null)
export const credentialName = signal('')
export const credentialValue = signal('')
export const removing = signal<string | null>(null)
export const sendingCredential = signal(false)
export const credentialError = signal('')

export const originOf = (url: string): string => URL.parse(url.trim())?.origin ?? ''

export const registeredNames = (owner: string | null, origin: string): string[] =>
  (flowList.value?.credentials ?? [])
    .filter((item) => item.owner === owner && item.origin === origin)
    .map(({ name }) => name)

export function openCredentials(target: Managing, name = '') {
  managing.value = target
  credentialName.value = name
  credentialValue.value = ''
  removing.value = null
  credentialError.value = ''
}

export function closeCredentials() {
  managing.value = null
  credentialValue.value = ''
}

export function startOverwriting(name: string) {
  credentialName.value = name
  credentialValue.value = ''
  removing.value = null
}

async function send(failure: string, action: (target: Managing) => Promise<string>) {
  const target = managing.value
  if (!target || sendingCredential.value) return
  sendingCredential.value = true
  credentialError.value = ''
  try {
    const error = await action(target)
    if (managing.value) credentialError.value = error
  } catch {
    if (managing.value) credentialError.value = failure
  } finally {
    sendingCredential.value = false
  }
}

export const saveCredential = () =>
  send('登録できませんでした', async (target) => {
    const name = credentialName.value.trim()
    const value = credentialValue.value
    const owner = target.owner ?? (await target.prepareOwner?.())
    if (!owner) return 'フローを一時保存できなかったため、登録していません'
    if (managing.value === target) managing.value = { ...target, owner }
    const response = await api.credentials[':id'].$put({
      param: { id: owner },
      json: { origin: target.origin, name, value },
    })
    if (isSignedOut(response)) return ''
    const result = await response.json()
    if ('error' in result) return result.error
    await loadFlows()
    credentialName.value = ''
    credentialValue.value = ''
    target.onSaved?.(name)
    return ''
  })

export const removeCredential = (name: string) =>
  send('削除できませんでした', async ({ owner, origin }) => {
    removing.value = null
    if (!owner) return ''
    const response = await api.credentials[':id'].$delete({
      param: { id: owner },
      query: { origin, name },
    })
    if (isSignedOut(response)) return ''
    const result = await response.json()
    if ('error' in result) return result.error
    await loadFlows()
    return ''
  })
