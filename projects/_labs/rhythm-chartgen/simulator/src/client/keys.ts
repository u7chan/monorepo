import { DIFFICULTIES } from "../shared/contract"
import { LEAD_IN_MS } from "./audio/transport"
import { player } from "./player"
import { settings } from "./settings"

const LANE_KEYS = ["KeyD", "KeyF", "KeyJ", "KeyK"]

export function listenKeys() {
  window.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const lane = LANE_KEYS.indexOf(event.code)
    if (lane >= 0) {
      if (!event.repeat) player.press(lane, event.timeStamp)
      return
    }
    if (usesKey(event)) return
    const action = shortcut(event)
    if (!action) return
    event.preventDefault()
    action()
  })
  window.addEventListener("keyup", (event) => {
    const lane = LANE_KEYS.indexOf(event.code)
    if (lane >= 0) player.release(lane)
  })
  // 押したまま別の窓へ移ると keyup が届かず、押しっぱなしの表示が残る
  window.addEventListener("blur", () =>
    LANE_KEYS.forEach((_, lane) => player.release(lane)),
  )
}

/** フォーカス中の部品が自分の操作に使うキーは横取りしない。 */
function usesKey({ target, code }: KeyboardEvent) {
  if (!(target instanceof HTMLElement)) return false
  if (code === "Space")
    return target.matches("button, summary, select, input[type=checkbox]")
  return target.matches("select, input[type=range], input[type=radio]")
}

function shortcut({ code, shiftKey }: KeyboardEvent): (() => void) | undefined {
  const beats = shiftKey ? 4 : 1
  switch (code) {
    case "Space":
      return () => player.toggle()
    case "ArrowLeft":
      return () => player.step(-beats)
    case "ArrowRight":
      return () => player.step(beats)
    case "ArrowUp":
      return () => changeSpeed(0.5)
    case "ArrowDown":
      return () => changeSpeed(-0.5)
    case "KeyA":
      return () => (settings.auto.value = !settings.auto.value)
    case "Home":
      return () => player.seek(-LEAD_IN_MS)
    case "BracketLeft":
      return () => player.markLoop("start")
    case "BracketRight":
      return () => player.markLoop("end")
    case "Escape":
      return () => player.clearLoop()
    case "Digit1":
    case "Digit2":
    case "Digit3":
      return () =>
        player.selectDifficulty(DIFFICULTIES[Number(code.at(-1)) - 1]!)
  }
}

function changeSpeed(amount: number) {
  settings.speed.value = Math.min(
    Math.max(settings.speed.value + amount, 1),
    10,
  )
}
