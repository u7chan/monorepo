import { signal } from "hono/jsx/signal"
import { player } from "./player"
import { discardWarning } from "./ui/format"

export const savedModes = signal(new Set<string>())
export const interrupted = signal(false)

player.original.subscribe(() => (savedModes.value = new Set()))

export function discardNotice() {
  const unsaved = [...player.variants.value.keys()].filter(
    (mode) => !savedModes.value.has(mode),
  )
  return discardWarning(unsaved.length, interrupted.value)
}

export function confirmDiscard() {
  const notice = discardNotice()
  return !notice || window.confirm(`${notice}続けますか？`)
}

export function listenUnload() {
  window.addEventListener("beforeunload", (event) => {
    if (discardNotice()) event.preventDefault()
  })
}
