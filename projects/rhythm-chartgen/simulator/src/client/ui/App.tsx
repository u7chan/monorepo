import {
  Arrange,
  MainOverview,
  openArrange,
  sidePanel,
  ViewSwitch,
} from "./Arrange"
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
        <ViewSwitch />
      </Library>
      <Stage />
      <MainOverview />
      <Side />
      <Dock />
      <DropOverlay />
      <SongDialog />
    </main>
  )
}

function Side() {
  const arranging = sidePanel.value === "arrange"
  return (
    <aside
      class={arranging ? "side arranging" : "side"}
      aria-label={arranging ? "アレンジ" : "成績と設定"}
    >
      <div class="side-tabs segmented" role="group" aria-label="右側の表示">
        <button
          type="button"
          aria-pressed={`${!arranging}`}
          onClick={() => (sidePanel.value = "play")}
        >
          成績・設定
        </button>
        <button
          type="button"
          aria-pressed={`${arranging}`}
          onClick={openArrange}
        >
          アレンジ
        </button>
      </div>
      {arranging ? (
        <Arrange />
      ) : (
        <>
          <Score />
          <SettingsPanel />
        </>
      )}
    </aside>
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
