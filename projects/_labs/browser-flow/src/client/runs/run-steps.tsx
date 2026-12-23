import type { Run } from '../../shared/types'
import './run-steps.css'

function stepState(run: Run, index: number) {
  if (run.step === null || index > run.step) return 'waiting'
  if (index < run.step) return 'done'
  return run.status === 'succeeded' ? 'done' : run.status
}

export function RunSteps({ run }: { run: Run }) {
  return (
    <ol class="run-steps">
      {run.steps.map((label, index) => (
        <li key={index} data-state={stepState(run, index)}>
          {label}
        </li>
      ))}
    </ol>
  )
}
