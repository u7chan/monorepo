import { Arrange, MainOverview } from "./Arrange"
import { Dock } from "./Dock"
import { DropOverlay, Library } from "./Library"
import { Score } from "./Score"
import { SettingsPanel } from "./SettingsPanel"
import { SongDialog } from "./SongDialog"
import { Stage } from "./Stage"

export function App() {
  return (
    <main class="app" onMouseDown={keepFocus}>
      <Library>
        <Arrange />
      </Library>
      <Stage />
      <MainOverview />
      <aside class="side" aria-label="成績と設定">
        <Score />
        <SettingsPanel />
      </aside>
      <Dock />
      <DropOverlay />
      <SongDialog />
    </main>
  )
}

/** マウスで押した部品にフォーカスが残ると、続けて押した Space がそのボタンに取られる。 */
function keepFocus(event: MouseEvent) {
  if (
    event.target instanceof Element &&
    event.target.closest("button, .timeline") &&
    !event.target.closest("dialog")
  ) {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur()
    event.preventDefault()
  }
}
