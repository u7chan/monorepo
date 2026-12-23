import type { FlowSummary } from '../../shared/types'
import { openEditor } from '../editor/editor-store'
import { RunLog } from '../runs/run-log'
import { RunFailure } from '../runs/run-failure'
import { RunSteps } from '../runs/run-steps'
import { RunValues } from '../runs/run-values'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { formatDateTime } from '../ui/date-time'
import './flow-item.css'
import { deletingFlow, freshRunStartedAt, runningRun, startRun } from './flows-store'

function FlowResult({ flow }: { flow: FlowSummary }) {
  const { lastRun, lastSuccess, missingSecrets } = flow
  const ownRun = runningRun.value?.flowId === flow.id ? runningRun.value : null
  const failedRun = lastRun?.status === 'failed' ? lastRun : null
  const isLatest = !ownRun && !failedRun
  const isFresh = isLatest && lastRun !== null && lastRun.startedAt === freshRunStartedAt.value
  return (
    <>
      {missingSecrets.length > 0 && (
        <Alert>環境変数が設定されていません: {missingSecrets.join(', ')}</Alert>
      )}
      {lastSuccess && <RunValues values={lastSuccess.values} fresh={isFresh} />}
      {lastSuccess && !isLatest && (
        <p class="note">{formatDateTime(lastSuccess.finishedAt)} に取得</p>
      )}
      {!lastSuccess && isLatest && !missingSecrets.length && (
        <p class="note">まだ取得していません</p>
      )}
      {ownRun && <RunSteps run={ownRun} />}
      {!ownRun && failedRun && <RunFailure run={failedRun} />}
      <div class="footer">
        {isLatest && lastRun && <RunLog run={lastRun} values={lastSuccess?.values ?? {}} />}
        <div class="manage">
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
        </div>
      </div>
    </>
  )
}

export function FlowItem({ flow }: { flow: FlowSummary }) {
  const running = runningRun.value
  return (
    <section class="flow-item">
      <div>
        <h2>{flow.name}</h2>
        {flow.description && <p class="description">{flow.description}</p>}
      </div>
      <div class="run">
        <Button
          look="outline"
          disabled={running !== null || flow.missingSecrets.length > 0}
          onClick={() => void startRun(flow.id)}
        >
          {running?.flowId === flow.id ? '実行中' : '実行'}
        </Button>
      </div>
      <div class="result">
        <FlowResult flow={flow} />
      </div>
    </section>
  )
}
