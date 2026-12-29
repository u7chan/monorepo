import { signal } from 'hono/jsx/signal'
import type { Run, StepShot } from '../../shared/types'

export type Frame = {
  step: number | null
  title: string
  label: string
  source: string
  shot: StepShot | null
}

type Viewing = { frames: Frame[]; index: number }

export const viewing = signal<Viewing | null>(null)
export const isNaming = signal(false)

const pathOf = (run: Run, path: string) => `/api/flows/${run.flowId}/${path}?at=${run.finishedAt}`

export function stepFrame(run: Run, step: number): Frame | null {
  const shot = run.log?.[step]?.shot
  if (!shot) return null
  const title = `手順 ${step + 1} の画面`
  return { step, title, label: run.steps[step]!, source: pathOf(run, `shots/${step}`), shot }
}

export function takenFrame(run: Run): Frame | null {
  const taken = run.log?.findLastIndex(({ shot }) => shot?.hiddenKeys) ?? -1
  return stepFrame(run, taken < 0 ? run.steps.length - 1 : taken)
}

export function failureFrame(run: Run): Frame | null {
  if (!run.hasScreenshot) return null
  return {
    step: null,
    title: '失敗したときの画面',
    label: run.error ?? '',
    source: pathOf(run, 'screenshot'),
    shot: null,
  }
}

const framesOf = (run: Run): Frame[] =>
  [...run.steps.map((_, step) => stepFrame(run, step)), failureFrame(run)].filter(
    (frame) => frame !== null,
  )

export function openShots(run: Run, { source }: Frame) {
  const frames = framesOf(run)
  viewing.value = { frames, index: frames.findIndex((frame) => frame.source === source) }
}

export function closeShots() {
  viewing.value = null
}

export function showShot(index: number) {
  if (viewing.value?.frames[index]) viewing.value = { ...viewing.value, index }
}

export function moveShot(by: 1 | -1) {
  if (viewing.value) showShot(viewing.value.index + by)
}
