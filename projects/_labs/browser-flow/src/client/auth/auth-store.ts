import { signal } from 'hono/jsx/signal'
import { api } from '../api'

export const authenticated = signal<boolean | null>(null)
export const registered = signal(true)
export const authError = signal('')
export const wrongPin = signal(false)
export const submittingPin = signal(false)

export function clearPinError() {
  wrongPin.value = false
  authError.value = ''
}

export function isSignedOut(response: { status: number }): boolean {
  if (response.status !== 401) return false
  authenticated.value = false
  return true
}

export async function checkSession(): Promise<boolean> {
  try {
    const session = await (await api.auth.session.$get()).json()
    registered.value = session.registered
    authenticated.value = session.authenticated
    return session.authenticated
  } catch {
    authenticated.value = false
    authError.value = 'サーバーに接続できません'
    return false
  }
}

export async function submitPin(pin: string) {
  submittingPin.value = true
  try {
    const endpoint = registered.value ? api.auth.login : api.auth.register
    const response = await endpoint.$post({ json: { pin } })
    if (response.ok || response.status === 409) return location.reload()
    const result = await response.json()
    wrongPin.value = response.status === 401
    authError.value = 'error' in result ? result.error : ''
  } catch {
    authError.value = 'サーバーに接続できません'
  }
  submittingPin.value = false
}
