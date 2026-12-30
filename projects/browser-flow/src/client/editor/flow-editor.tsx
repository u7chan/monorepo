import { useEffect } from 'hono/jsx/dom'
import { loadFlows } from '../flows/flows-store'
import { inputValue } from '../ui/input-value'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { Elapsed } from '../ui/elapsed'
import { BackIcon } from '../ui/icons'
import { CancelButton, CheckButton } from './check-button'
import { address, isConfirmed, savingFlow, stopped } from './steps-store'
import { checking, checkingSince, checkingText, startedLoggedIn } from './check-store'
import {
  editorAlerts,
  closeEditor,
  isDraftSaved,
  losesResult,
  saveDraft,
  saveFlow,
  saveProblem,
} from './editor-store'
import { editingFlow, flowName } from './flow-content'
import './flow-editor.css'
import { StepList } from './step-list'
import { StepPhoto } from './step-photo'
import { stepsWidth } from './steps-width'
import { canTest, startTest } from './test-run-store'
import { WidthHandle } from './width-handle'

function status(): string {
  if (checking.value) return checkingText()
  const note = saveProblem() || (losesResult() ? '保存すると、前回の結果は消えます' : '')
  const isCurrent = isConfirmed() || stopped.value !== ''
  const start = startedLoggedIn.value && isCurrent ? 'ログイン済みの状態から確かめました' : ''
  return [start, isDraftSaved() ? '一時保存済み' : '', note].filter(Boolean).join('。')
}

export function FlowEditor() {
  useEffect(() => () => void loadFlows(), [])
  const busy = checking.value || savingFlow.value
  return (
    <main class="flow-editor">
      <header>
        <Button look="quiet" onClick={closeEditor}>
          <BackIcon />
          一覧に戻る
        </Button>
        <h1>{editingFlow.value ? 'フローを編集' : 'フローを追加'}</h1>
        <input
          class="field"
          aria-label="フローの名前"
          placeholder="フローの名前"
          value={flowName.value}
          onInput={(event: Event) => {
            flowName.value = inputValue(event)
          }}
        />
      </header>
      {editorAlerts().length > 0 && (
        <Alert>
          {editorAlerts().map((message) => (
            <div key={message}>{message}</div>
          ))}
        </Alert>
      )}
      <div class="columns" style={{ '--steps-width': `${stepsWidth.value}px` }}>
        <StepList />
        <WidthHandle />
        <StepPhoto />
      </div>
      <footer>
        <span role="status">
          {status()}
          {checking.value && <Elapsed since={checkingSince.value} />}
        </span>
        {checking.value ? <CancelButton /> : <CheckButton look="outline" />}
        <Button look="outline" disabled={!canTest()} onClick={() => void startTest()}>
          実行テスト
        </Button>
        <Button
          look="outline"
          disabled={busy || !address.value.trim() || isDraftSaved()}
          onClick={() => void saveDraft()}
        >
          一時保存
        </Button>
        <Button disabled={busy || saveProblem() !== ''} onClick={() => void saveFlow()}>
          保存
        </Button>
      </footer>
    </main>
  )
}
