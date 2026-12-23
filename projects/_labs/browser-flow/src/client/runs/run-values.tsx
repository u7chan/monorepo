import { useEffect, useRef, useState } from 'hono/jsx/dom'
import type { Values } from '../../shared/types'
import { Button } from '../ui/button'
import { copyText } from '../ui/copy-text'
import './run-values.css'

const messageMs = 2000

const labels = {
  ready: 'コピー',
  copied: 'コピーしました',
  failed: 'コピーできませんでした',
}

export function RunValues({ values }: { values: Values }) {
  const json = JSON.stringify(values, null, 2)
  const code = useRef<HTMLElement>(null)
  const [state, setState] = useState<keyof typeof labels>('ready')
  useEffect(() => {
    if (state === 'ready') return
    const timer = setTimeout(() => setState('ready'), messageMs)
    return () => clearTimeout(timer)
  }, [state])
  return (
    <div class="run-values">
      <header>
        JSON
        <Button
          look="quiet"
          onClick={async () =>
            setState((await copyText(json, code.current!)) ? 'copied' : 'failed')
          }
        >
          <span aria-live="polite">{labels[state]}</span>
        </Button>
      </header>
      <pre>
        <code ref={code}>{json}</code>
      </pre>
    </div>
  )
}
