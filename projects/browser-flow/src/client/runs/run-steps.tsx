import { Fragment } from 'hono/jsx/dom'
import type { Run, StepDetail, Values } from '../../shared/types'
import { CheckIcon, CloseIcon, StopIcon } from '../ui/icons'
import { Spinner } from '../ui/spinner'
import { foldLines } from './fold-lines'
import './run-steps.css'
import { ShotButton } from './shot-button'
import { stepFrame } from './shots-store'
import { splitTakenText } from './taken-text'

const maxDelayMs = 900

const stateLabels = {
  waiting: 'まだ',
  running: '実行中',
  done: '完了',
  failed: '失敗',
  stopped: '中止',
}

function stepState(run: Run, index: number): keyof typeof stateLabels {
  if (run.step === null || index > run.step) return 'waiting'
  if (index < run.step) return 'done'
  return run.status === 'succeeded' ? 'done' : run.status
}

function Marker({ state }: { state: keyof typeof stateLabels }) {
  return (
    <span class="marker" role="img" aria-label={stateLabels[state]}>
      {state === 'running' && <Spinner />}
      {state === 'failed' && <CloseIcon />}
      {state === 'stopped' && <StopIcon />}
      {state !== 'failed' && state !== 'stopped' && <CheckIcon />}
    </span>
  )
}

function formatDuration(ms: number) {
  return ms < 1000 ? `${ms}ミリ秒` : `${(ms / 1000).toFixed(1)}秒`
}

function Source({ text, values }: { text: string; values: Values }) {
  if (!text.startsWith('<')) return text
  return splitTakenText(text, values).map((part, index) =>
    part.isTaken ? <mark key={index}>{part.text}</mark> : part.text,
  )
}

function Detail({ detail, values }: { detail: StepDetail; values: Values }) {
  if (typeof detail === 'string')
    return (
      <code>
        <Source text={detail} values={values} />
      </code>
    )
  const { key, source, image } = detail
  return (
    <div class="taken-line">
      <span class="key">{key}</span>
      <code>
        {source === null ? '要素がありません' : <Source text={source} values={values} />}
        {image !== undefined && (
          <span class="image">
            画像のファイル名: <mark>{image}</mark>
          </span>
        )}
      </code>
    </div>
  )
}

const rowOf = (detail: StepDetail | undefined) =>
  typeof detail === 'object' ? detail.row : undefined

function DetailLines({ lines, values }: { lines: StepDetail[]; values: Values }) {
  return lines.map((detail, line) => {
    const row = rowOf(detail)
    return (
      <Fragment key={line}>
        {row !== undefined && row !== rowOf(lines[line - 1]) && <p class="row">{row} 件目</p>}
        <Detail detail={detail} values={values} />
      </Fragment>
    )
  })
}

type DetailsProps = { lines: StepDetail[]; values: Values; state: keyof typeof stateLabels }

function Details({ lines, values, state }: DetailsProps) {
  // 途中と失敗では末尾を残す: 今していることや、失敗の原因は最後の行に出る
  const { head, folded, tail } = foldLines(lines, state === 'done' ? 'head' : 'tail')
  return (
    <>
      <DetailLines lines={head} values={values} />
      {folded.length > 0 && (
        <details class="folded">
          <summary>
            <span class="open">ほか {folded.length} 行を表示</span>
            <span class="close">{folded.length} 行を折りたたむ</span>
          </summary>
          <DetailLines lines={folded} values={values} />
        </details>
      )}
      <DetailLines lines={tail} values={values} />
    </>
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
            <Details
              lines={run.log?.[index]?.details ?? []}
              values={values}
              state={stepState(run, index)}
            />
          </div>
          <StepShot run={run} step={index} />
        </li>
      ))}
    </ol>
  )
}
