import type { Run } from '../../shared/types'
import { formatDateTime } from '../ui/date-time'
import './run-log.css'
import { RunSteps } from './run-steps'

export function RunLog({ run }: { run: Run }) {
  return (
    <details class="run-log">
      <summary>
        {run.finishedAt && `${formatDateTime(run.finishedAt)} に取得 `}
        <span>実行ログ</span>
      </summary>
      <RunSteps run={run} />
    </details>
  )
}
