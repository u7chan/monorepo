import { batch } from 'hono/jsx/signal'

export type Move = (to: number) => void

const slideMs = 200
const swirlMs = 320
const edgeHeight = 80
const scrollStep = 16

const itemsIn = (list: HTMLElement) => [
  ...list.querySelectorAll<HTMLElement>(':scope > [data-sortable]'),
]

const isSorting = (list: HTMLElement) => 'sorting' in list.dataset

const separatorsIn = (list: HTMLElement) => [
  ...list.querySelectorAll<HTMLElement>(':scope > :not([data-sortable])'),
]

const isReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

function findPlace(handle: EventTarget | null) {
  const item = (handle as HTMLElement).closest<HTMLElement>('[data-sortable]')!
  const list = item.parentElement!
  return { item, list, from: itemsIn(list).indexOf(item) }
}

function finishAnimations(list: HTMLElement) {
  for (const animation of list.getAnimations({ subtree: true }))
    if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish()
}

// 上端をそのまま測らない: 回り込んでいる途中は傾いていて、上端がずれる
function topOf(item: HTMLElement) {
  const { top, height } = item.getBoundingClientRect()
  return top + (height - item.offsetHeight) / 2
}

const swirlOf = (list: HTMLElement, goesUp: boolean) => {
  if (!('swirl' in list.dataset)) return 'none'
  return goesUp ? 'translateX(12px) rotate(4deg)' : 'translateX(-12px) rotate(-4deg)'
}

function swirl(list: HTMLElement, item: HTMLElement, goesUp: boolean) {
  const turned = swirlOf(list, goesUp)
  if (turned === 'none' || isReducedMotion()) return
  const { transform } = getComputedStyle(item)
  item.animate(
    { transform: [transform, turned, 'none'] },
    { duration: swirlMs, easing: 'ease-in-out' },
  )
}

function lookOf(item: HTMLElement) {
  const { boxShadow, borderColor } = getComputedStyle(item)
  return { boxShadow, borderColor }
}

type Slide = { list: HTMLElement; item: HTMLElement; to: number; move: Move; hasFocus?: boolean }

function slide({ list, item, to, move, hasFocus = false }: Slide) {
  const before = itemsIn(list)
  const from = before.indexOf(item)
  const tops = before.map(topOf)
  const separatorTops = separatorsIn(list).map(topOf)
  const turns = before.map((other) => getComputedStyle(other).transform)
  const grabbed = lookOf(item)
  for (const other of [...before, ...separatorsIn(list)]) other.style.translate = ''
  delete list.dataset.sorting
  delete item.dataset.dragging
  if (from >= 0 && from !== to) {
    batch(() => move(to))
    tops.splice(to, 0, ...tops.splice(from, 1))
    turns.splice(to, 0, ...turns.splice(from, 1))
  }
  // 途中の動きを残さない: 開いた実行ログが高さ 0 から開き直し、行き先を測り間違える
  finishAnimations(list)
  // 動かす前の要素をたどらない: 番号をキーにした一覧では、要素は動かず、中身だけが入れ替わる
  const after = itemsIn(list)
  const moved = after[to]
  if (hasFocus && moved) {
    moved.querySelector<HTMLElement>('.sort-handle')?.focus({ preventScroll: true })
    moved.scrollIntoView({ block: 'nearest' })
  }
  if (isReducedMotion() || after.length !== before.length) return
  after.forEach((other, index) => {
    const distance = tops[index]! - topOf(other)
    const turn = turns[index]!
    if (!distance && turn === 'none' && other !== moved) return
    const translate = [`0 ${distance}px`, '0 0']
    const { boxShadow, borderColor } = lookOf(other)
    const keyframes =
      other === moved
        ? {
            translate,
            zIndex: [1, 1],
            boxShadow: [grabbed.boxShadow, boxShadow],
            borderColor: [grabbed.borderColor, borderColor],
          }
        : {
            translate,
            transform: hasFocus ? [turn, swirlOf(list, distance > 0), 'none'] : [turn, 'none'],
          }
    const duration = hasFocus && 'swirl' in list.dataset ? swirlMs : slideMs
    other.animate(keyframes, { duration, easing: 'ease-out' })
  })
  separatorsIn(list).forEach((separator, index) => {
    const distance = (separatorTops[index] ?? topOf(separator)) - topOf(separator)
    if (distance)
      separator.animate(
        { translate: [`0 ${distance}px`, '0 0'] },
        { duration: slideMs, easing: 'ease-out' },
      )
  })
}

function placeItems(list: HTMLElement, dragged: HTMLElement, viewportTop: number): number {
  const items = itemsIn(list)
  const from = items.indexOf(dragged)
  const height = dragged.offsetHeight
  const first = items[0]!
  const last = items.at(-1)!
  const second = items[1] ?? first
  const shift = height + second.offsetTop - first.offsetTop - first.offsetHeight
  const lowest = last.offsetTop + last.offsetHeight - height
  const wanted = viewportTop - list.getBoundingClientRect().top + list.scrollTop
  const top = Math.max(first.offsetTop, Math.min(wanted, lowest))
  let to = from
  items.forEach((item, index) => {
    if (index === from) return
    const middle = item.offsetTop + item.offsetHeight / 2
    const goesDown = index < from && top < middle
    const goesUp = index > from && top + height > middle
    if (goesDown) to--
    if (goesUp) to++
    const isShifted = goesDown || goesUp
    if (isShifted !== (item.style.translate !== ''))
      swirl(list, item, isShifted ? goesUp : index < from)
    const separator = index < from ? item.nextElementSibling : item.previousElementSibling
    if (separator instanceof HTMLElement && !('sortable' in separator.dataset)) {
      const difference = index < from ? height - item.offsetHeight : item.offsetHeight - height
      separator.style.translate = isShifted ? `0 ${difference}px` : ''
    }
    item.style.translate = goesDown ? `0 ${shift}px` : goesUp ? `0 ${-shift}px` : ''
  })
  dragged.style.translate = `0 ${top - dragged.offsetTop}px`
  return to
}

function scrollerOf(list: HTMLElement): HTMLElement | null {
  for (let box: HTMLElement | null = list; box; box = box.parentElement)
    if (
      ['auto', 'scroll'].includes(getComputedStyle(box).overflowY) &&
      box.scrollHeight > box.clientHeight
    )
      return box
  return null
}

function scrollAtEdge(scroller: HTMLElement | null, pointerY: number) {
  const { top, bottom } = scroller?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight }
  const above = Math.max(0, top + edgeHeight - pointerY)
  const below = Math.max(0, pointerY - (bottom - edgeHeight))
  const strength = Math.max(-1, Math.min((below - above) / edgeHeight, 1))
  if (strength) (scroller ?? window).scrollBy(0, strength * scrollStep)
}

export function startDrag(event: PointerEvent, move: Move) {
  const handle = event.currentTarget as HTMLElement
  const { item, list } = findPlace(handle)
  if (event.button !== 0 || isSorting(list)) return
  const scroller = scrollerOf(list)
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
    const from = itemsIn(list).indexOf(item)
    slide({ list, item, to: isDropped && item.isConnected ? place() : from, move })
  }

  function follow() {
    if (!item.isConnected) return end(false)
    if (hasMoved) scrollAtEdge(scroller, pointerY)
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

export function moveByKey(event: KeyboardEvent, move: Move) {
  const step = { ArrowUp: -1, ArrowDown: 1 }[event.key]
  if (!step) return
  event.preventDefault()
  const { item, list, from } = findPlace(event.currentTarget)
  const to = from + step
  if (isSorting(list) || to < 0 || to >= itemsIn(list).length) return
  slide({ list, item, to, move, hasFocus: true })
}
