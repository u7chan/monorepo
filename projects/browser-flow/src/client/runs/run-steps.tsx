import type { Run, Values } from '../../shared/types'
import { Spinner } from '../ui/spinner'
import './run-steps.css'
import { ShotButton } from './shot-button'
import { stepFrame } from './shots-store'
import { splitTakenText } from './taken-text'

function stepState(run: Run, index: number) {
  if (run.step === null || index > run.step) return 'waiting'
  if (index < run.step) return 'done'
  return run.status === 'succeeded' ? 'done' : run.status
}

function formatDuration(ms: number) {
  return ms < 1000 ? `${ms}ミリ秒` : `${(ms / 1000).toFixed(1)}秒`
}

function Detail({ text, values }: { text: string; values: Values }) {
  if (!text.startsWith('<')) return <code>{text}</code>
  return (
    <code>
      {splitTakenText(text, values).map((part, index) =>
        part.isTaken ? <mark key={index}>{part.text}</mark> : part.text,
      )}
    </code>
  )
}

function StepShot({ run, step }: { run: Run; step: number }) {
  const frame = stepFrame(run, step)
  return (
    frame && (
      <span class="shot">
        <ShotButton run={run} frame={frame} />
      </span>
    )
  )
}

export function RunSteps({ run, values = {} }: { run: Run; values?: Values }) {
  return (
    <ol class="run-steps">
      {run.steps.map((label, index) => (
        <li key={index} data-state={stepState(run, index)}>
          {stepState(run, index) === 'running' && <Spinner />}
          <div>
            {label}
            {run.log?.[index]?.ms != null && <small>{formatDuration(run.log[index].ms)}</small>}
            {run.log?.[index]?.details.map((detail, line) => (
              <Detail key={line} text={detail} values={values} />
            ))}
          </div>
          <StepShot run={run} step={index} />
        </li>
      ))}
    </ol>
  )
}
