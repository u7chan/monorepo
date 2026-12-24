import { useEffect, useRef, useState } from 'hono/jsx/dom'
import { Button } from './button'
import './copy-block.css'
import { copyText } from './copy-text'

const messageMs = 2000

const labels = {
  ready: 'コピー',
  copied: 'コピーしました',
  failed: 'コピーできませんでした',
}

export function CopyBlock({ title, text }: { title: string; text: string }) {
  const code = useRef<HTMLElement>(null)
  const [state, setState] = useState<keyof typeof labels>('ready')
  useEffect(() => {
    if (state === 'ready') return
    const timer = setTimeout(() => setState('ready'), messageMs)
    return () => clearTimeout(timer)
  }, [state])
  return (
    <div class="copy-block">
      <header>
        {title}
        <Button
          look="quiet"
          onClick={async () =>
            setState((await copyText(text, code.current!)) ? 'copied' : 'failed')
          }
        >
          <span aria-live="polite">{labels[state]}</span>
        </Button>
      </header>
      <pre>
        <code ref={code}>{text}</code>
      </pre>
    </div>
  )
}
