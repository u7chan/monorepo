import { useEffect } from 'hono/jsx/dom'
import { loadFlows } from '../flows/flows-store'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { Elapsed } from '../ui/elapsed'
import { BackIcon } from '../ui/icons'
import { CancelButton, CheckButton } from './check-button'
import {
  address,
  checking,
  checkingSince,
  checkingText,
  editorAlerts,
  closeEditor,
  editingFlow,
  flowName,
  isConfirmed,
  isDraftSaved,
  losesResult,
  saveDraft,
  saveFlow,
  saveProblem,
  savingFlow,
  startedLoggedIn,
  stopped,
} from './editor-store'
import './flow-editor.css'
import { StepList } from './step-list'
import { StepPhoto } from './step-photo'
import { canTest, startTest } from './test-run-store'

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
            flowName.value = (event.currentTarget as HTMLInputElement).value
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
      <div class="columns">
        <StepList />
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
