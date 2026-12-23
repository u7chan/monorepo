import type { FlowSummary } from '../../shared/types'
import { openEditor } from '../editor/editor-store'
import { RunLog } from '../runs/run-log'
import { RunFailure } from '../runs/run-failure'
import { RunSteps } from '../runs/run-steps'
import { RunValues } from '../runs/run-values'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import './flow-item.css'
import { deletingFlow, runningRun, startRun } from './flows-store'

export function FlowItem({ flow }: { flow: FlowSummary }) {
  const running = runningRun.value
  const ownRun = running?.flowId === flow.id ? running : null
  return (
    <section class="flow-item">
      <header>
        <div>
          <h2>{flow.name}</h2>
          {flow.description && <p class="description">{flow.description}</p>}
        </div>
        <div class="actions">
          {flow.editable && (
            <Button look="quiet" disabled={ownRun !== null} onClick={() => openEditor(flow)}>
              編集
            </Button>
          )}
          <Button
            look="quiet"
            disabled={ownRun !== null}
            onClick={() => {
              deletingFlow.value = flow
            }}
          >
            削除
          </Button>
          <Button
            disabled={running !== null || flow.missingSecrets.length > 0}
            onClick={() => void startRun(flow.id)}
          >
            {ownRun ? '実行中' : '実行'}
          </Button>
        </div>
      </header>
      {flow.missingSecrets.length > 0 && (
        <Alert>環境変数が設定されていません: {flow.missingSecrets.join(', ')}</Alert>
      )}
      <RunValues result={flow.lastSuccess} />
      {ownRun ? (
        <RunSteps run={ownRun} />
      ) : flow.lastRun?.status === 'failed' ? (
        <RunFailure run={flow.lastRun} />
      ) : (
        flow.lastRun && <RunLog run={flow.lastRun} />
      )}
    </section>
  )
}
