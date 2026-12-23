import type { Child } from 'hono/jsx'
import './alert.css'

export function Alert({ children }: { children: Child }) {
  return (
    <div class="alert" role="alert">
      {children}
    </div>
  )
}
