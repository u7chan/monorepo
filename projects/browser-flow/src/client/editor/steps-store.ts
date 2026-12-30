import { signal } from 'hono/jsx/signal'
import type {
  Box,
  DraftStep,
  PageAction,
  PageControl,
  PageField,
  PageShot,
  Run,
} from '../../shared/types'
import { stepFrame } from '../runs/shots-store'
import type { Point } from './list-range'
import type { ListPick, PickedList } from './picked-list'

export type Pick = Omit<PageField, 'list'> & {
  list?: PickedList
  text?: string | null
  rows?: ListPick['rows']
  at?: Point
  folded?: boolean
}

export type Step = Omit<DraftStep, 'fields'> & { id: number; picks: Pick[] }

export const stepTitles: Record<Step['kind'], string> = {
  click: '押す',
  fill: '入力する',
  goto: 'URL を開く',
  extract: '値を取得',
}

export type Taking =
  { kind: 'value' } | { kind: 'range'; pick: number | null } | { kind: 'cells'; pick: number }

export type Selection = 'open' | 'take' | Step['id']

export const editorId = signal<string | null>(null)
export const address = signal('')
export const steps = signal<Step[]>([])
export const lastPicks = signal<Pick[]>([])
export const lastGroup = signal<string | undefined>(undefined)

// null は、ログイン済みで飛ばした手順。編集画面を開いてから、まだ一度も撮っていない
export const shots = signal<(PageShot | null)[]>([])

// 変えた手順より後の、古くなった写真。選ぶためには使わない
export const oldPhotos = signal<ReadonlyMap<Selection, string>>(new Map())

export const confirmed = signal(false)
export const stopped = signal('')
export const selected = signal<Selection>('open')
export const addingAt = signal<number | null>(null)
export const repicking = signal<number | null>(null)
export const taking = signal<Taking>({ kind: 'value' })
export const editorError = signal('')
export const savingFlow = signal(false)
let lastId = 0

export const newStep = ({
  fields = [],
  ...step
}: Partial<DraftStep> & { kind: Step['kind'] }): Step => ({
  target: null,
  label: '',
  text: '',
  credential: null,
  ...step,
  picks: fields,
  id: ++lastId,
})

export const stepOf = (action: PageAction): Step =>
  newStep(action.kind === 'goto' ? { kind: action.kind, text: action.url } : action)

export const takingIndex = () =>
  steps.value.findIndex(({ id, kind }) => id === selected.value && kind === 'extract')

export const isTakingSelected = () => selected.value === 'take' || takingIndex() >= 0

// 選んでいる取得の手順の値を読み書きする。ほかの手順を選んでいる間は、最後の取得を指す
export const picks = {
  get value(): Pick[] {
    return steps.value[takingIndex()]?.picks ?? lastPicks.value
  },
  set value(next: Pick[]) {
    const index = takingIndex()
    if (index < 0) lastPicks.value = next
    else steps.value = steps.value.with(index, { ...steps.value[index]!, picks: next })
  },
}

// undefined は、オブジェクトにまとめない
export const group = {
  get value(): string | undefined {
    const step = steps.value[takingIndex()]
    return step ? step.group : lastGroup.value
  },
  set value(next: string | undefined) {
    const index = takingIndex()
    if (index < 0) lastGroup.value = next
    else steps.value = steps.value.with(index, { ...steps.value[index]!, group: next })
  },
}

export const isMidway = ({ kind }: Step) => kind === 'extract'

export const takesMidway = () => steps.value.some(isMidway)

// 選んでいる間は隠さない: 値をすべて外したとたんに、操作していた手順が消えてしまう
export const showsLastTake = () =>
  !takesMidway() || lastPicks.value.length > 0 || selected.value === 'take'

const photoKeys = (): Selection[] => ['open', ...steps.value.map(({ id }) => id), 'take']

export function photosOf(run: Run): Map<Selection, string> {
  const photos = photoKeys().map((key, index) => [key, stepFrame(run, index)?.source] as const)
  return new Map(photos.flatMap(([key, source]) => (source ? [[key, source]] : [])))
}

export function rememberPhotos() {
  const photos = new Map(oldPhotos.value)
  const keys = photoKeys()
  shots.value.forEach((shot, index) => {
    if (!shot) return
    const source = `data:image/jpeg;base64,${shot.image}`
    photos.set(keys[index + 1]!, source)
    if (!index) photos.set('open', source)
  })
  oldPhotos.value = photos
}

export function oldPhoto(): string | undefined {
  const keys = photoKeys()
  return keys
    .slice(0, keys.indexOf(selected.value) + 1)
    .map((key) => oldPhotos.value.get(key))
    .findLast((source) => source !== undefined)
}

export function select(value: Selection) {
  selected.value = value === 'take' && !showsLastTake() ? steps.value.at(-1)!.id : value
  addingAt.value = null
  stopPicking()
  const isOnlyLists = picks.value.length > 0 && picks.value.every(isListPick)
  taking.value = isOnlyLists ? { kind: 'cells', pick: 0 } : { kind: 'value' }
}

export function stopPicking() {
  repicking.value = null
}

export function take(next: Taking) {
  stopPicking()
  taking.value = next
}

export const isListPick = (pick: Pick): pick is Pick & ListPick => pick.list !== undefined

// 写真の枚数で決めない: 最後の手順を外すと枚数は足りるが、値は外す前のまま残る
export const isConfirmed = () => confirmed.value

export function shownShot(): PageShot | null | undefined {
  if (selected.value === 'open') return shots.value[0]
  if (selected.value === 'take') return isConfirmed() ? shots.value.at(-1) : undefined
  return shots.value[steps.value.findIndex(({ id }) => id === selected.value)]
}

// 値を読む手順は画面を変えないので、増減しても確かめ直しは要らない
export function isPickable(): boolean {
  if (selected.value === 'take') return isConfirmed()
  return !!shots.value[takingIndex()]
}

export const shownTexts = () => (isPickable() ? (shownShot()?.texts ?? []) : [])

// 前の値を残さない: 写真が変わったのに、変わる前の値が並んで見える
export const forgetTaken = (step: Step): Step => ({
  ...step,
  picks: step.picks.map(({ text: _, rows: __, ...pick }) => pick),
})

export function keepShots(index: number, chosen = shots.value[index]?.chosen ?? null) {
  shots.value = shots.value
    .slice(0, index + 1)
    .map((shot, at) => (at === index && shot ? { ...shot, chosen } : shot))
  confirmed.value = false
  stopped.value = ''
}

const isSameBox = (a: Box, b: Box) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

export const isChosen = (control: PageControl, shot: PageShot) =>
  shot.chosen !== null && isSameBox(control, shot.chosen)
