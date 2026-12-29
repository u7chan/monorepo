import { useLayoutEffect, useRef } from 'hono/jsx/dom'

const reducesMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

function copyOf(view: Element): { copy: HTMLElement; top: number; left: number } {
  const copy = view.cloneNode(true) as HTMLElement
  for (const image of copy.querySelectorAll('img')) image.decoding = 'sync'
  return { copy, top: view.scrollTop, left: view.scrollLeft }
}

export function useCrossfade(shown: string) {
  const current = useRef<HTMLDivElement>(null)
  const leaving = useRef<HTMLDivElement>(null)
  const last = useRef(shown)
  const old = useRef<ReturnType<typeof copyOf> | null>(null)
  if (last.current !== shown) {
    last.current = shown
    // effect の中では写さない: そのときには前の画面が外れていて、スクロールの位置も残らない
    const view = current.current?.firstElementChild
    old.current = view && !reducesMotion() ? copyOf(view) : null
  }
  useLayoutEffect(() => {
    const layer = leaving.current
    if (!layer || !old.current) return
    const { copy, top, left } = old.current
    old.current = null
    layer.replaceChildren(copy)
    copy.scrollTo({ top, left, behavior: 'instant' })
    // 新しい画面は薄くしない: 両方を薄くすると、途中で背景が透けて暗く点滅する
    const fade = copy.animate({ opacity: [1, 0] }, { duration: 300, easing: 'ease-in-out' })
    fade.onfinish = () => copy.remove()
  }, [shown])
  return { current, leaving }
}
