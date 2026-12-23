import { useState } from 'hono/jsx/dom'
import type { PageControl } from '../../shared/types'
import { Button } from '../ui/button'
import { useInitialFocus } from '../ui/use-initial-focus'
import { filling, openingPage, operate } from './editor-store'
import './fill-control.css'

export function FillControl({ control }: { control: PageControl }) {
  const input = useInitialFocus()
  const [text, setText] = useState('')
  const isReady = text.trim() !== '' && !openingPage.value
  const fill = () => {
    if (isReady) void operate(control, text)
  }
  return (
    <div class="fill-control">
      <label for="fill-text">
        {control.name ? `「${control.name}」` : '選んだ欄'}に入力する文字
      </label>
      <input
        id="fill-text"
        ref={input}
        class="field"
        value={text}
        onInput={(event: Event) => setText((event.currentTarget as HTMLInputElement).value)}
        onKeyDown={(event: KeyboardEvent) => {
          // isComposing だけで見分けない: Safari は、変換を確定する Enter を false で送る
          if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
          event.preventDefault()
          fill()
        }}
      />
      <Button disabled={!isReady} onClick={fill}>
        入力する
      </Button>
      <Button
        look="quiet"
        onClick={() => {
          filling.value = null
        }}
      >
        やめる
      </Button>
    </div>
  )
}
