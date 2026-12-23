import type { Run } from '../../shared/types'
import { Alert } from '../ui/alert'
import { formatDateTime } from '../ui/date-time'
import './run-failure.css'
import { RunSteps } from './run-steps'

export function RunFailure({ run }: { run: Run }) {
  const screenshot = `/api/flows/${run.flowId}/screenshot?at=${run.finishedAt}`
  return (
    <div class="run-failure">
      <Alert>
        {run.finishedAt && `${formatDateTime(run.finishedAt)} に失敗: `}
        {run.error}
      </Alert>
      <RunSteps run={run} />
      {run.hasScreenshot && (
        <a href={screenshot} target="_blank" rel="noreferrer">
          <img src={screenshot} alt="失敗したときの画面" />
        </a>
      )}
    </div>
  )
}
