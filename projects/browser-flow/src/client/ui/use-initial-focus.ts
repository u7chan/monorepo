import { useEffect, useRef } from 'hono/jsx/dom'

// autoFocus 属性にしない: 画面を開いたあとに追加した要素では、フォーカスが移らない
export function useInitialFocus<T extends HTMLElement = HTMLInputElement>(enabled = true) {
  const element = useRef<T>(null)
  useEffect(() => {
    if (enabled) element.current?.focus()
  }, [])
  return element
}
