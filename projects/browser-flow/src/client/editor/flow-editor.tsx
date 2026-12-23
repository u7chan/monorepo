import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import {
  address,
  check,
  checking,
  closeEditor,
  editingFlow,
  editorError,
  flowName,
  losesResult,
  saveFlow,
  saveProblem,
  savingFlow,
} from './editor-store'
import './flow-editor.css'
import { StepList } from './step-list'
import { StepPhoto } from './step-photo'

function status(): string {
  if (checking.value) return '最初から操作しています'
  return saveProblem() || (losesResult() ? '保存すると、前回の結果は消えます' : '')
}

export function FlowEditor() {
  const busy = checking.value || savingFlow.value
  return (
    <main class="flow-editor">
      <header>
        <Button look="quiet" onClick={closeEditor}>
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
      {editorError.value && <Alert>{editorError.value}</Alert>}
      <div class="columns">
        <StepList />
        <StepPhoto />
      </div>
      <footer>
        <span role="status">{status()}</span>
        <Button
          look="outline"
          disabled={busy || !address.value.trim()}
          onClick={() => void check()}
        >
          最初から確かめる
        </Button>
        <Button disabled={busy || saveProblem() !== ''} onClick={() => void saveFlow()}>
          保存
        </Button>
      </footer>
    </main>
  )
}
