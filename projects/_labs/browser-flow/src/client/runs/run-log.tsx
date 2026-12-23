import type { Run } from '../../shared/types'
import './run-log.css'
import { RunSteps } from './run-steps'

export function RunLog({ run }: { run: Run }) {
  return (
    <details class="run-log">
      <summary>実行ログ</summary>
      <RunSteps run={run} />
    </details>
  )
}
