import { batch } from 'hono/jsx/signal'
import { moveFlow } from './flows-store'

const slideMs = 200
const edgeHeight = 80
const scrollStep = 16

const itemsIn = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>('.flow-item')]

const isSorting = (list: HTMLElement) => 'sorting' in list.dataset

const isReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

function findPlace(handle: EventTarget | null) {
  const item = (handle as HTMLElement).closest<HTMLElement>('.flow-item')!
  const list = item.parentElement!
  return { item, list, from: itemsIn(list).indexOf(item) }
}

function finishAnimations(list: HTMLElement) {
  for (const animation of list.getAnimations({ subtree: true }))
    if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish()
}

function slide(list: HTMLElement, moved: HTMLElement, change: () => void, focused?: HTMLElement) {
  const tops = itemsIn(list).map((item) => [item, item.getBoundingClientRect().top] as const)
  for (const [item] of tops) item.style.translate = ''
  delete list.dataset.sorting
  batch(change)
  // 途中の動きを残さない: 開いた実行ログが高さ 0 から開き直し、行き先を測り間違える
  finishAnimations(list)
  delete moved.dataset.dragging
  if (focused) {
    focused.focus({ preventScroll: true })
    moved.scrollIntoView({ block: 'nearest' })
  }
  if (isReducedMotion()) return
  for (const [item, top] of tops) {
    const distance = top - item.getBoundingClientRect().top
    if (!distance) continue
    const translate = [`0 ${distance}px`, '0 0']
    const keyframes = item === moved ? { translate, zIndex: [1, 1] } : { translate }
    item.animate(keyframes, { duration: slideMs, easing: 'ease-out' })
  }
}

function placeItems(list: HTMLElement, dragged: HTMLElement, viewportTop: number): number {
  const items = itemsIn(list)
  const from = items.indexOf(dragged)
  const height = dragged.offsetHeight
  const shift = height + Number.parseFloat(getComputedStyle(list).rowGap)
  const first = items[0]!
  const last = items.at(-1)!
  const lowest = last.offsetTop + last.offsetHeight - height
  const wanted = viewportTop - list.getBoundingClientRect().top
  const top = Math.max(first.offsetTop, Math.min(wanted, lowest))
  let to = from
  items.forEach((item, index) => {
    if (index === from) return
    const middle = item.offsetTop + item.offsetHeight / 2
    const goesDown = index < from && top < middle
    const goesUp = index > from && top + height > middle
    if (goesDown) to--
    if (goesUp) to++
    item.style.translate = goesDown ? `0 ${shift}px` : goesUp ? `0 ${-shift}px` : ''
  })
  dragged.style.translate = `0 ${top - dragged.offsetTop}px`
  return to
}

function scrollAtEdge(pointerY: number) {
  const above = Math.max(0, edgeHeight - pointerY)
  const below = Math.max(0, pointerY - (innerHeight - edgeHeight))
  const strength = Math.max(-1, Math.min((below - above) / edgeHeight, 1))
  if (strength) scrollBy(0, strength * scrollStep)
}

export function startDrag(event: PointerEvent, id: string) {
  const handle = event.currentTarget as HTMLElement
  const { item, list } = findPlace(handle)
  if (event.button !== 0 || isSorting(list)) return
  const startY = event.clientY
  const grabbedAt = startY - item.getBoundingClientRect().top
  const listening = new AbortController()
  const { signal } = listening
  let pointerY = startY
  let hasMoved = false
  let frame = 0

  const place = () => placeItems(list, item, pointerY - grabbedAt)

  function end(isDropped: boolean) {
    if (signal.aborted) return
    listening.abort()
    cancelAnimationFrame(frame)
    const to = item.isConnected ? place() : 0
    slide(list, item, () => {
      if (isDropped) void moveFlow(id, to)
    })
  }

  function follow() {
    if (!item.isConnected) return end(false)
    if (hasMoved) scrollAtEdge(pointerY)
    place()
    frame = requestAnimationFrame(follow)
  }

  finishAnimations(list)
  handle.setPointerCapture(event.pointerId)
  list.dataset.sorting = ''
  item.dataset.dragging = ''
  handle.addEventListener(
    'pointermove',
    ({ clientY }) => {
      pointerY = clientY
      hasMoved ||= Math.abs(pointerY - startY) > 4
    },
    { signal },
  )
  handle.addEventListener('pointerup', () => end(true), { signal })
  handle.addEventListener('lostpointercapture', () => end(false), { signal })
  window.addEventListener('keydown', ({ key }) => key === 'Escape' && end(false), { signal })
  follow()
}

export function moveByKey(event: KeyboardEvent, id: string) {
  const step = { ArrowUp: -1, ArrowDown: 1 }[event.key]
  if (!step) return
  event.preventDefault()
  const handle = event.currentTarget as HTMLElement
  const { item, list, from } = findPlace(handle)
  const to = from + step
  if (isSorting(list) || to < 0 || to >= itemsIn(list).length) return
  slide(list, item, () => void moveFlow(id, to), handle)
}
