import type { Child } from 'hono/jsx'
import './alert.css'
import { AlertIcon } from './icons'

export function Alert({ children }: { children: Child }) {
  return (
    <div class="alert" role="alert">
      <AlertIcon />
      <div>{children}</div>
    </div>
  )
}
