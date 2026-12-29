import type { Run, Values } from '../../shared/types'
import { CheckIcon, CloseIcon } from '../ui/icons'
import { Spinner } from '../ui/spinner'
import './run-steps.css'
import { ShotButton } from './shot-button'
import { stepFrame } from './shots-store'
import { splitTakenText } from './taken-text'

const maxDelayMs = 900

const stateLabels = { waiting: 'まだ', running: '実行中', done: '完了', failed: '失敗' }

function stepState(run: Run, index: number): keyof typeof stateLabels {
  if (run.step === null || index > run.step) return 'waiting'
  if (index < run.step) return 'done'
  return run.status === 'succeeded' ? 'done' : run.status
}

function Marker({ state }: { state: keyof typeof stateLabels }) {
  return (
    <span class="marker" role="img" aria-label={stateLabels[state]}>
      {state === 'running' && <Spinner />}
      {state === 'failed' ? <CloseIcon /> : <CheckIcon />}
    </span>
  )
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
        <li
          key={index}
          data-state={stepState(run, index)}
          style={{
            '--delay': `${Math.round(index * Math.min(120, maxDelayMs / run.steps.length))}ms`,
          }}
        >
          <Marker state={stepState(run, index)} />
          <span class="number">{index + 1}</span>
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
