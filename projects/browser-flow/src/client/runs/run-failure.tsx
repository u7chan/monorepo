import type { Run } from '../../shared/types'
import { Alert } from '../ui/alert'
import { formatDateTime } from '../ui/date-time'
import './run-failure.css'
import { RunSteps } from './run-steps'
import { ShotButton } from './shot-button'
import { failureFrame } from './shots-store'

export function RunFailure({ run }: { run: Run }) {
  const frame = failureFrame(run)
  return (
    <div class="run-failure">
      {run.status === 'stopped' ? (
        <p>{run.finishedAt && `${formatDateTime(run.finishedAt)} に`}中止しました</p>
      ) : (
        <Alert>
          {run.finishedAt && `${formatDateTime(run.finishedAt)} に失敗: `}
          {run.error}
        </Alert>
      )}
      <RunSteps run={run} />
      {frame && (
        <div class="screen">
          <ShotButton run={run} frame={frame} />
        </div>
      )}
    </div>
  )
}
