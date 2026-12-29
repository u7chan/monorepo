import { signal } from 'hono/jsx/signal'
import { placesOf } from '../../shared/places'
import { describeTarget } from '../../shared/describe'
import type { PageShot, PageView, TakenValues } from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'
import { readPageEvents } from './page-events'
import {
  type Pick,
  editorId,
  address,
  steps,
  lastPicks,
  shots,
  confirmed,
  stopped,
  addingAt,
  editorError,
  savingFlow,
  isMidway,
  showsLastTake,
  rememberPhotos,
  select,
  stopPicking,
  isConfirmed,
  forgetTaken,
  isChosen,
} from './steps-store'
import {
  flowName,
  editingFlow,
  missingInOperation,
  missingInStep,
  toAction,
  keepsSavedSteps,
  lastTake,
  missingInTake,
} from './flow-content'

export type Progress = { text: string; tone: 'done' | 'todo' | 'bad' | 'running' }

export const checking = signal(false)
export const checkingSince = signal(0)
const retryingLogin = signal(false)
export const previewing = signal(false)
export const startedLoggedIn = signal(false)

// shots に直接入れない: 途中で接続が切れたときに、確かめ終えた写真とみなしてしまう
const liveShots = signal<(PageShot | null)[]>([])

const checkingCount = signal(0)
export let session = 0
let running: AbortController | null = null
let titledName = ''

export function stopRunning() {
  session++
  running?.abort()
  running = null
}

export function resetChecks() {
  stopRunning()
  titledName = ''
  startedLoggedIn.value = false
  confirmed.value = false
  checking.value = false
  liveShots.value = []
  previewing.value = false
  stopped.value = ''
}

export function cancelCheck() {
  if (!checking.value) return
  stopRunning()
  if (liveShots.value.length > shots.value.length) {
    shots.value = liveShots.value
    steps.value = steps.value.map(forgetTaken)
    rememberPhotos()
  }
  startedLoggedIn.value = false
  checking.value = false
  liveShots.value = []
}

export const liveShot = () => (checking.value ? liveShots.value.at(-1) : undefined)

export const runningNumber = () =>
  checking.value ? Math.min(liveShots.value.length + 1, checkingCount.value) : null

function runningProgress(number: number, running: number): Progress {
  if (number === running) return { text: '実行中', tone: 'running' }
  return { text: number < running ? '確認済み' : '', tone: 'done' }
}

function progress(missing: string, isDone: boolean): Progress {
  if (missing) return { text: missing, tone: 'todo' }
  if (isDone) return { text: '確認済み', tone: 'done' }
  return { text: keepsSavedSteps() ? '' : '未確認', tone: 'todo' }
}

export function openProgress(): Progress {
  const running = runningNumber()
  if (running !== null) return runningProgress(1, running)
  return progress(address.value.trim() ? '' : 'URL を入力', shots.value.length > 0)
}

export function stepProgress(index: number): Progress {
  const running = runningNumber()
  if (running !== null) return runningProgress(index + 2, running)
  if (stopped.value && index === shots.value.length - 1) return { text: 'ここで停止', tone: 'bad' }
  const step = steps.value[index]!
  const missing = missingInStep(step)
  if (!isMidway(step)) return progress(missing, shots.value.length > index + 1)
  return takenProgress(step.picks, missing, shots.value.length > index + 1)
}

export function takeProgress(): Progress {
  const running = runningNumber()
  if (running !== null) return runningProgress(steps.value.length + 2, running)
  return takenProgress(lastPicks.value, missingInTake(lastTake()), isConfirmed())
}

function takenProgress(picks: Pick[], missing: string, isDone: boolean): Progress {
  if (!missing && isDone && picks.some(({ text, rows }) => text === null || rows === null))
    return { text: '取れない値あり', tone: 'bad' }
  return progress(missing, isDone)
}

type CheckedView = Omit<PageView, 'shots'> & { shots: (PageShot | null)[] }

export async function preview() {
  if (!shots.value.length) await check({ onlyOpen: true })
}

function runningText(number: number): string {
  if (number === 1) return 'ページを開いています'
  const step = steps.value[number - 2]
  if (!step || isMidway(step)) return '値を取得しています'
  if (step.kind === 'goto') return 'ページを開いています'
  const { kind, target, label } = step
  const name = label ? `「${label}」` : target && target.by !== 'css' ? describeTarget(target) : ''
  if (kind === 'click') return `${name && `${name}を`}押しています`
  return `${name && `${name}に`}入力しています`
}

export function checkingText(): string {
  const number = runningNumber() ?? 1
  const text = runningText(number)
  if (previewing.value) return text
  const start = startedLoggedIn.value
    ? 'ログイン済みの状態から開始。'
    : retryingLogin.value
      ? '失敗したため、ログインからやり直し。'
      : ''
  return `${start}手順 ${number} / ${checkingCount.value}：${text}`
}

type CheckOptions = { onlyOpen?: boolean; fresh?: boolean }

export async function check(options: CheckOptions = {}) {
  retryingLogin.value = false
  if (!(await checkOnce(options))) return
  retryingLogin.value = true
  // fresh にしない: 失敗したログインはもう捨てられていて、別のタブの新しいログインまで消してしまう
  await checkOnce()
}

const missesValue = ({ midway, ...last }: Omit<PageView, 'shots'>) =>
  [...midway, last].some(
    ({ saved, lists }) => saved.some(({ text }) => text === null) || lists.includes(null),
  )

async function checkOnce({ onlyOpen = false, fresh = false }: CheckOptions = {}): Promise<boolean> {
  const url = address.value.trim()
  if (checking.value || savingFlow.value || !url) return false
  const opened = session
  const controller = new AbortController()
  running = controller
  const incomplete = steps.value.find((step) => missingInOperation(step))
  const ready = incomplete ? steps.value.slice(0, steps.value.indexOf(incomplete)) : steps.value
  const sent = onlyOpen ? [] : ready
  const isWhole = sent.length === steps.value.length
  addingAt.value = null
  stopPicking()
  editorError.value = ''
  stopped.value = ''
  previewing.value = onlyOpen
  liveShots.value = []
  startedLoggedIn.value = false
  checkingCount.value = sent.length + (isWhole && !onlyOpen && showsLastTake() ? 2 : 1)
  checkingSince.value = Date.now()
  checking.value = true
  try {
    const { saved, lists } = placesOf(isWhole ? lastPicks.value : [])
    const response = await api.pages.$post(
      { json: { id: editorId.value, fresh, url, actions: sent.flatMap(toAction), saved, lists } },
      { init: { signal: controller.signal } },
    )
    if (isSignedOut(response)) return false
    let skipped: (PageShot | null)[] = []
    for await (const event of readPageEvents(response)) {
      if (opened !== session) return false
      if ('resumed' in event) {
        startedLoggedIn.value = true
        skipped = Array.from({ length: event.resumed }, (_, index) => shots.value[index] ?? null)
        continue
      }
      if ('shot' in event) {
        // resumed のときに入れない: 飛ばしたログインの手順を、操作しているように見せてしまう
        liveShots.value = [...skipped.splice(0), ...liveShots.value, event.shot]
        continue
      }
      if ('error' in event) {
        editorError.value = event.error
        return false
      }
      showResult({ ...event.view, shots: liveShots.value }, isWhole)
      if (incomplete && !onlyOpen && event.view.stopped === null) select(incomplete.id)
      return (
        (event.view.stopped !== null || missesValue(event.view)) &&
        startedLoggedIn.value &&
        steps.value.some(({ retriesLogin }) => retriesLogin)
      )
    }
    if (opened === session) editorError.value = '途中で接続が切れました。もう一度確かめてください'
  } catch {
    if (opened === session) editorError.value = 'ページを開けませんでした'
  } finally {
    if (opened === session) {
      running = null
      checking.value = false
      liveShots.value = []
    }
  }
  return false
}

function fillPicks(picks: Pick[], { saved, lists }: TakenValues): Pick[] {
  const texts = new Map(saved.map(({ css, text }) => [css, text]))
  const rows = lists.values()
  return picks.map((pick) =>
    pick.list
      ? { ...pick, rows: rows.next().value ?? null }
      : { ...pick, text: texts.get(pick.css) ?? null },
  )
}

function showResult(result: CheckedView, isWhole: boolean) {
  shots.value = result.shots
  confirmed.value = result.stopped === null && isWhole
  const midway = result.midway.values()
  steps.value = steps.value.map((step, index) => {
    if (isMidway(step)) {
      const taken = midway.next().value
      return taken ? { ...step, picks: fillPicks(step.picks, taken) } : forgetTaken(step)
    }
    const shot = result.shots[index]
    const action = result.actions[index]
    const control = shot?.controls.find((item) => isChosen(item, shot))
    return {
      ...step,
      target: action && 'target' in action ? action.target : step.target,
      label: control?.name || step.label,
    }
  })
  if (!editingFlow.value && (!flowName.value || flowName.value === titledName)) {
    titledName = result.title.trim()
    flowName.value = titledName
  }
  if (result.stopped !== null) {
    stopped.value = result.stopped
    select(steps.value[result.shots.length - 1]!.id)
  } else if (isWhole) {
    lastPicks.value = fillPicks(lastPicks.value, result)
  }
  rememberPhotos()
}
