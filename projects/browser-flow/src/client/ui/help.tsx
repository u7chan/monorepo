import type { Child } from 'hono/jsx'
import './help.css'

export function Help({ id, label, children }: { id: string; label: string; children: Child }) {
  return (
    <span class="help">
      <button type="button" aria-label={label} popovertarget={id}>
        ?
      </button>
      <div id={id} popover="auto">
        {children}
      </div>
    </span>
  )
}
