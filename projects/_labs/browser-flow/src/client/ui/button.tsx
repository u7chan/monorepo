import type { Child } from 'hono/jsx'
import './button.css'

type ButtonProps = { disabled?: boolean; onClick: () => void; children: Child }

export function Button({ disabled, onClick, children }: ButtonProps) {
  return (
    <button type="button" class="button" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  )
}
