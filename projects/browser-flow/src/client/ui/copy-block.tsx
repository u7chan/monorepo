import { useEffect, useRef, useState } from 'hono/jsx/dom'
import { Button } from './button'
import './copy-block.css'
import { copyText } from './copy-text'
import { downloadText } from './download-text'
import { AlertIcon, CheckIcon, CopyIcon, DownloadIcon } from './icons'

const messageMs = 2000

const labels = {
  ready: 'コピー',
  copied: 'コピーしました',
  failed: 'コピーできませんでした',
}

type Props = { title: string; text: string; fileName?: string }

export function CopyBlock({ title, text, fileName }: Props) {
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
        <span class="title">{title}</span>
        {fileName && (
          <Button look="quiet" title="ダウンロード" onClick={() => downloadText(text, fileName)}>
            <DownloadIcon />
            <span class="visually-hidden">ダウンロード</span>
          </Button>
        )}
        <Button
          look="quiet"
          title={labels.ready}
          onClick={async () =>
            setState((await copyText(text, code.current!)) ? 'copied' : 'failed')
          }
        >
          <span class="copy-state" data-state={state}>
            <CopyIcon />
            {state === 'failed' ? <AlertIcon /> : <CheckIcon />}
          </span>
          <span class={state === 'failed' ? '' : 'visually-hidden'} aria-live="polite">
            {labels[state]}
          </span>
        </Button>
      </header>
      <pre>
        <code ref={code}>{text}</code>
      </pre>
    </div>
  )
}
