import type { Child } from 'hono/jsx'
import './button.css'

type ButtonProps = {
  type?: 'button' | 'submit'
  look?: 'primary' | 'outline' | 'quiet' | 'danger'
  disabled?: boolean
  onClick?: () => void
  children: Child
}

export function Button({
  type = 'button',
  look = 'primary',
  disabled,
  onClick,
  children,
}: ButtonProps) {
  return (
    <button type={type} class="button" data-look={look} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  )
}
