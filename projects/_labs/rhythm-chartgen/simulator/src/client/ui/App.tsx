import { Dock } from "./Dock"
import { Library } from "./Library"
import { Score } from "./Score"
import { SettingsPanel } from "./SettingsPanel"
import { Stage } from "./Stage"

export function App() {
  return (
    <main class="app" onMouseDown={keepFocus}>
      <Library />
      <Stage />
      <aside class="side" aria-label="成績と設定">
        <Score />
        <SettingsPanel />
      </aside>
      <Dock />
    </main>
  )
}

/** マウスで押した部品にフォーカスが残ると、続けて押した Space がそのボタンに取られる。 */
function keepFocus(event: MouseEvent) {
  if (
    event.target instanceof Element &&
    event.target.closest("button, .timeline")
  )
    event.preventDefault()
}
