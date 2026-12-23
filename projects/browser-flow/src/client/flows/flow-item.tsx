import type { FlowSummary } from '../../shared/types'
import { openCredentials } from '../credentials/credentials-store'
import { openEditor } from '../editor/editor-store'
import { RunLog } from '../runs/run-log'
import { RunFailure } from '../runs/run-failure'
import { RunSteps } from '../runs/run-steps'
import { RunValues } from '../runs/run-values'
import { ShotButton } from '../runs/shot-button'
import { stepFrame } from '../runs/shots-store'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { formatDateTime } from '../ui/date-time'
import { KeyIcon, PlayIcon } from '../ui/icons'
import './flow-item.css'
import { deleting, exporting, flowList, runningRun, startRun } from './flows-store'

function FlowResult({ flow }: { flow: FlowSummary }) {
  const { lastRun, lastSuccess, missingSecrets, missingCredentials } = flow
  const ownRun = runningRun.value?.flowId === flow.id ? runningRun.value : null
  const failedRun = lastRun?.status === 'failed' ? lastRun : null
  const draft = flowList.value?.drafts.find(({ id }) => id === flow.id)
  const isLatest = !ownRun && !failedRun
  const lastFrame = isLatest && lastRun && stepFrame(lastRun, lastRun.steps.length - 1)
  return (
    <>
      {missingSecrets.length > 0 && (
        <Alert>環境変数が設定されていません: {missingSecrets.join(', ')}</Alert>
      )}
      {missingCredentials.length > 0 && (
        <Alert>シークレットが登録されていません: {missingCredentials.join(', ')}</Alert>
      )}
      {lastSuccess && (
        <div class="taken">
          <RunValues values={lastSuccess.values} />
          {lastFrame && <ShotButton run={lastRun} frame={lastFrame} />}
        </div>
      )}
      {lastSuccess && !isLatest && (
        <p class="note">{formatDateTime(lastSuccess.finishedAt)} に取得</p>
      )}
      {!lastSuccess && isLatest && !missingSecrets.length && !missingCredentials.length && (
        <p class="note">まだ取得していません</p>
      )}
      {ownRun && <RunSteps run={ownRun} />}
      {!ownRun && failedRun && <RunFailure run={failedRun} />}
      <div class="footer">
        {isLatest && lastRun && <RunLog run={lastRun} values={lastSuccess?.values ?? {}} />}
        <div class="manage">
          {flow.credentials.length > 0 && (
            <Button
              look="quiet"
              onClick={() =>
                openCredentials({ owner: flow.id, origin: flow.origin }, missingCredentials[0])
              }
            >
              <KeyIcon />
              <span class="secret-label">シークレット</span>
            </Button>
          )}
          <Button
            look="quiet"
            onClick={() => {
              exporting.value = { id: flow.id, name: flow.name }
            }}
          >
            書き出す
          </Button>
          {flow.editable && (
            <Button look="quiet" disabled={ownRun !== null} onClick={() => openEditor(flow, draft)}>
              編集
            </Button>
          )}
          <Button
            look="quiet"
            disabled={ownRun !== null}
            onClick={() => {
              deleting.value = { kind: 'flow', id: flow.id, name: flow.name }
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
          disabled={
            running !== null || flow.missingSecrets.length > 0 || flow.missingCredentials.length > 0
          }
          onClick={() => void startRun(flow.id)}
        >
          {running?.flowId === flow.id ? (
            '実行中'
          ) : (
            <>
              <PlayIcon />
              実行
            </>
          )}
        </Button>
      </div>
      <div class="result">
        <FlowResult flow={flow} />
      </div>
    </section>
  )
}
