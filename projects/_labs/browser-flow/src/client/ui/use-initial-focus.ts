import { useEffect, useRef } from 'hono/jsx/dom'

// autoFocus 属性にしない: 画面を開いたあとに追加した要素では、フォーカスが移らない
export function useInitialFocus(enabled = true) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (enabled) input.current?.focus()
  }, [])
  return input
}
