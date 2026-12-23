import type { Run } from '../../shared/types'
import './run-steps.css'

function stepState(run: Run, index: number) {
  if (run.step === null || index > run.step) return 'waiting'
  if (index < run.step) return 'done'
  return run.status === 'succeeded' ? 'done' : run.status
}

function formatDuration(ms: number) {
  return ms < 1000 ? `${ms}ミリ秒` : `${(ms / 1000).toFixed(1)}秒`
}

function Detail({ text }: { text: string }) {
  if (!text.startsWith('<')) return <code>{text}</code>
  return (
    <code>
      {text
        .split(/(<[^>]*(?:>|$))/)
        .map((part, index) =>
          part.trim() && !part.startsWith('<') ? <mark key={index}>{part}</mark> : part,
        )}
    </code>
  )
}

export function RunSteps({ run }: { run: Run }) {
  return (
    <ol class="run-steps">
      {run.steps.map((label, index) => (
        <li key={index} data-state={stepState(run, index)}>
          <div>
            {label}
            {run.log?.[index]?.ms != null && <small>{formatDuration(run.log[index].ms)}</small>}
            {run.log?.[index]?.details.map((detail, line) => (
              <Detail key={line} text={detail} />
            ))}
          </div>
        </li>
      ))}
    </ol>
  )
}
