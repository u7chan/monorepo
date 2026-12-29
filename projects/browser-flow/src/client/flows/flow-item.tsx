import type { FlowSummary } from '../../shared/types'
import { openCredentials } from '../credentials/credentials-store'
import { openEditor } from '../editor/editor-store'
import { allowAgent, changingPermission } from '../mcp/mcp-store'
import { RunLog } from '../runs/run-log'
import { RunFailure } from '../runs/run-failure'
import { RunSteps } from '../runs/run-steps'
import { RunValues } from '../runs/run-values'
import { ShotButton } from '../runs/shot-button'
import { takenFrame } from '../runs/shots-store'
import { valuesFileName } from '../runs/values-file-name'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { formatDateTime } from '../ui/date-time'
import { Elapsed } from '../ui/elapsed'
import { KeyIcon, LogoutIcon, PlayIcon, StopIcon } from '../ui/icons'
import { SortHandle } from '../ui/sort-handle'
import './flow-item.css'
import {
  deleting,
  exporting,
  flowList,
  forgetLogin,
  moveFlow,
  runningRun,
  startRun,
  stoppingId,
  stopRun,
} from './flows-store'

function FlowResult({ flow }: { flow: FlowSummary }) {
  const { lastRun, lastSuccess, missingCredentials } = flow
  const ownRun = runningRun.value?.flowId === flow.id ? runningRun.value : null
  const unfinishedRun =
    lastRun?.status === 'failed' || lastRun?.status === 'stopped' ? lastRun : null
  const draft = flowList.value?.drafts.find(({ id }) => id === flow.id)
  const isLatest = !ownRun && !unfinishedRun
  const lastFrame = isLatest && lastRun && takenFrame(lastRun)
  return (
    <>
      {missingCredentials.length > 0 && (
        <Alert>シークレットが登録されていません: {missingCredentials.join(', ')}</Alert>
      )}
      {lastSuccess && (
        <div class="taken">
          <RunValues
            values={lastSuccess.values}
            fileName={valuesFileName(flow.name, lastSuccess.finishedAt)}
          />
          {lastFrame && <ShotButton run={lastRun} frame={lastFrame} />}
        </div>
      )}
      {lastSuccess && !isLatest && (
        <p class="note">{formatDateTime(lastSuccess.finishedAt)} に取得</p>
      )}
      {!lastSuccess && isLatest && !missingCredentials.length && (
        <p class="note">まだ取得していません</p>
      )}
      {ownRun && <RunSteps run={ownRun} />}
      {!ownRun && unfinishedRun && <RunFailure run={unfinishedRun} />}
      <div class="footer">
        {isLatest && lastRun && <RunLog run={lastRun} values={lastSuccess?.values ?? {}} />}
        <div class="manage">
          {flow.keepsLogin && (
            <Button
              look="quiet"
              title="覚えたログインを消し、次はログインから始めます"
              disabled={ownRun !== null}
              onClick={() => void forgetLogin(flow.id)}
            >
              <LogoutIcon />
              ログアウト
            </Button>
          )}
          {flow.credentials.length > 0 && (
            <Button
              look="quiet"
              onClick={() =>
                openCredentials({ owner: flow.id, origin: flow.origin }, missingCredentials[0])
              }
            >
              <KeyIcon />
              シークレット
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
          <Button look="quiet" disabled={ownRun !== null} onClick={() => openEditor(flow, draft)}>
            編集
          </Button>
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

function AgentPermission({ flow }: { flow: FlowSummary }) {
  return (
    <label class="agent">
      <input
        type="checkbox"
        role="switch"
        checked={flow.agentAllowed}
        disabled={changingPermission.value}
        onChange={(event: Event) => {
          const input = event.currentTarget as HTMLInputElement
          const allowed = input.checked
          // 押した結果のままにしない: 保存に失敗すると値が前回と同じで、描き直しても戻らない
          input.checked = flow.agentAllowed
          void allowAgent(flow.id, allowed)
        }}
      />
      Agent に許可
    </label>
  )
}

type FlowItemProps = { flow: FlowSummary; at: number; count: number }

export function FlowItem({ flow, at, count }: FlowItemProps) {
  const running = runningRun.value
  const ownRun = running?.flowId === flow.id ? running : null
  const isStopping = ownRun !== null && stoppingId.value === ownRun.id
  return (
    <section class="flow-item" data-sortable>
      <div class="heading">
        {count > 1 && (
          <SortHandle
            label={`「${flow.name}」`}
            at={at}
            count={count}
            move={(to) => void moveFlow(flow.id, to)}
          />
        )}
        <div>
          <h2>{flow.name}</h2>
          {flow.description && <p class="description">{flow.description}</p>}
        </div>
      </div>
      <AgentPermission flow={flow} />
      <div class="run">
        {ownRun?.status === 'running' && (
          <Button look="outline" disabled={isStopping} onClick={() => void stopRun(ownRun)}>
            <StopIcon />
            {isStopping ? '中止しています' : '中止'}
          </Button>
        )}
        <Button
          look="outline"
          disabled={running !== null || flow.missingCredentials.length > 0}
          onClick={() => void startRun(flow.id)}
        >
          {ownRun ? (
            <>
              実行中
              <Elapsed since={Date.parse(ownRun.startedAt)} />
            </>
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
