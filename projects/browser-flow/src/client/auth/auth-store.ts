import { signal } from 'hono/jsx/signal'
import { api } from '../api'

export const authenticated = signal<boolean | null>(null)
export const registered = signal(true)
export const authError = signal('')
export const wrongPin = signal(false)
export const newPin = signal('')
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

function confirmsNewPin(pin: string): boolean {
  if (!newPin.value) {
    newPin.value = pin
    return false
  }
  const matches = pin === newPin.value
  newPin.value = ''
  if (!matches) {
    wrongPin.value = true
    authError.value = 'PINが一致しません。最初から入力してください'
  }
  return matches
}

export async function submitPin(pin: string) {
  if (!registered.value && !confirmsNewPin(pin)) return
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
