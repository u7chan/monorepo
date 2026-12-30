import { signal } from 'hono/jsx/signal'
import { describeTarget } from '../../shared/describe'
import type { PageControl } from '../../shared/types'
import {
  type Step,
  address,
  addingAt,
  steps,
  lastPicks,
  lastGroup,
  shots,
  oldPhotos,
  confirmed,
  stopped,
  selected,
  newStep,
  isMidway,
  select,
  forgetTaken,
  keepShots,
} from './steps-store'
import { checking, cancelCheck } from './check-store'

export const copied = signal<Step['id'] | null>(null)
export const removing = signal<Step['id'] | 'take' | null>(null)

function changeStep(index: number, change: (step: Step) => Step) {
  steps.value = steps.value.map((step, at) => (at === index ? change(step) : step))
}

export function changeAddress(value: string) {
  address.value = value
  shots.value = []
  oldPhotos.value = new Map()
  confirmed.value = false
  stopped.value = ''
}

export function addStep(index: number, kind: Step['kind']) {
  insertStep(index, newStep({ kind }))
}

function insertStep(index: number, step: Step) {
  let current = steps.value
  if (!isMidway(step)) {
    keepShots(index, null)
    current = current.map((item, at) => (at >= index && isMidway(item) ? forgetTaken(item) : item))
  } else if (index < shots.value.length) {
    const shot = shots.value[index]
    shots.value = shots.value.toSpliced(index, 0, shot ? { ...shot, chosen: null } : null)
  }
  steps.value = current.toSpliced(index, 0, step)
  select(step.id)
}

function moveLastTakeToSteps() {
  if (!lastPicks.value.length) return
  const index = steps.value.length
  const step: Step = {
    ...newStep({ kind: 'extract' }),
    picks: lastPicks.value,
    group: lastGroup.value,
  }
  const photo = oldPhotos.value.get('take')
  if (photo) oldPhotos.value = new Map(oldPhotos.value).set(step.id, photo)
  if (index < shots.value.length) shots.value = [...shots.value, shots.value[index]!]
  steps.value = [...steps.value, step]
  lastPicks.value = []
  lastGroup.value = undefined
}

export function copyStep(target: Step['id'] | 'take') {
  if (checking.value) return
  if (target === 'take') {
    if (!lastPicks.value.length) return
    moveLastTakeToSteps()
  }
  const index =
    target === 'take' ? steps.value.length - 1 : steps.value.findIndex(({ id }) => id === target)
  const source = steps.value[index]
  if (!source) return
  // ログインの印は写さない: 印を付けられる手順は 1 つだけ
  const { endsLogin: _, retriesLogin: __, id: ___, ...rest } = source
  const copy: Step = { ...newStep({ kind: rest.kind }), ...rest }
  copied.value = copy.id
  insertStep(index + 1, copy)
}

export const sortableCount = () => steps.value.length + (lastPicks.value.length ? 1 : 0)

export function moveStep(from: number, to: number) {
  if (checking.value || from === to) return
  if (Math.max(from, to) === steps.value.length) {
    const isLastSelected = selected.value === 'take'
    moveLastTakeToSteps()
    if (isLastSelected) selected.value = steps.value.at(-1)!.id
  }
  const first = Math.min(from, to)
  const crossed = steps.value.slice(first, Math.max(from, to) + 1)
  steps.value = steps.value.toSpliced(from, 1).toSpliced(to, 0, steps.value[from]!)
  addingAt.value = null
  // 値を取得する手順どうしは同じページを読むので、入れ替えても確かめ直しは要らない
  if (crossed.every(isMidway)) return
  keepShots(first, null)
  steps.value = steps.value.map((step, at) => (at < first ? step : forgetTaken(step)))
}

export function removeStep(index: number) {
  cancelCheck()
  if (!isMidway(steps.value[index]!)) keepShots(index, null)
  else if (index + 1 < shots.value.length) shots.value = shots.value.toSpliced(index, 1)
  const isOperation = !isMidway(steps.value[index]!)
  steps.value = steps.value
    .toSpliced(index, 1)
    .map((step, at) => (isOperation && at === index ? forgetTaken(step) : step))
  select(steps.value[index]?.id ?? 'take')
}

export function confirmRemoval() {
  const target = removing.value
  removing.value = null
  if (target === 'take') {
    lastPicks.value = []
    lastGroup.value = undefined
    select(steps.value.at(-1)!.id)
    return
  }
  const index = steps.value.findIndex(({ id }) => id === target)
  if (index >= 0) removeStep(index)
}

export function rewriteStep(index: number, text: string) {
  keepShots(index)
  changeStep(index, (step) => ({ ...step, text }))
}

export const hasLoginEnd = () => steps.value.some(({ endsLogin }) => endsLogin)

export function markLoginEnd(index: number, isEnd: boolean) {
  steps.value = steps.value.map(({ endsLogin: _, retriesLogin: __, ...step }, at) =>
    at === index && isEnd ? { ...step, endsLogin: true } : step,
  )
}

export function setLoginRetry(index: number, retries: boolean) {
  steps.value = steps.value.map(({ retriesLogin: _, ...step }, at) =>
    at === index && retries ? { ...step, retriesLogin: true } : step,
  )
}

export function changeInput(index: number, credential: string | null) {
  keepShots(index)
  changeStep(index, (step) => ({ ...step, text: '', credential }))
}

export function chooseControl({ css, name, password, x, y, width, height }: PageControl) {
  const index = steps.value.findIndex(({ id }) => id === selected.value)
  if (index < 0 || checking.value) return
  keepShots(index, { x, y, width, height })
  changeStep(index, (step) => ({
    ...step,
    target: { by: 'css', css },
    label: name,
    ...(password && { text: '', credential: step.credential ?? '' }),
  }))
}

export function describeStep({ kind, target, label, text, credential }: Step): string {
  if (kind === 'goto') return text.trim() || 'まだ入れていません'
  if (!target) return 'まだ選んでいません'
  const css = target.by === 'css' ? target.css.replace(/^css:light=/, '') : ''
  const place = css ? (label ? `「${label}」` : css) : describeTarget(target)
  if (kind === 'click') return place
  return credential === null
    ? `${place}に「${text}」`
    : `${place}にシークレット${credential && `「${credential}」`}`
}
