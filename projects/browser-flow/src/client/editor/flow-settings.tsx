import { Help } from '../ui/help'
import { inputValue, isInputChecked } from '../ui/input-value'
import { checking } from './check-store'
import { flowDescription, keepsShots } from './flow-content'

export function FlowSettings() {
  return (
    <div class="flow-settings">
      <div class="name">
        <label for="flow-description">説明</label>
        <Help id="description-help" label="説明の使われ方">
          MCP で Agent に渡る、このフローの description です。Agent は <code>list_flows</code>{' '}
          で名前と説明を見て、実行するフローを選びます。「Agent に許可」したフローだけが対象です。
        </Help>
      </div>
      <textarea
        id="flow-description"
        class="field"
        rows={1}
        placeholder="Agent がフローを選ぶ手がかり"
        disabled={checking.value}
        value={flowDescription.value}
        onInput={(event: Event) => {
          flowDescription.value = inputValue(event)
        }}
      />
      <label class="keeps-shots">
        <input
          type="checkbox"
          checked={keepsShots.value}
          disabled={checking.value}
          aria-describedby="shots-note"
          onChange={(event: Event) => {
            keepsShots.value = isInputChecked(event)
          }}
        />
        実行した画面を残す
      </label>
      <p id="shots-note">氏名なども写ります。失敗したときの画面は、オフでも残します</p>
    </div>
  )
}
