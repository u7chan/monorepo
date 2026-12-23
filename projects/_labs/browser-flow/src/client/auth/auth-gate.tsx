import type { Child } from 'hono/jsx'
import { authenticated } from './auth-store'
import { PinForm } from './pin-form'

export function AuthGate({ children }: { children: Child }) {
  if (authenticated.value === null) return null
  return authenticated.value ? <>{children}</> : <PinForm />
}
