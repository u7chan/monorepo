import { signal } from 'hono/jsx/signal'
import { keysOf, pathOf, repeatedKeys } from '../../shared/fields'
import { operationsOf } from '../../shared/login'
import { describeTarget } from '../../shared/describe'
import { isPageUrl, normalizePageUrl } from '../../shared/page-url'
import type {
  Box,
  Draft,
  DraftContent,
  DraftStep,
  FlowSummary,
  PageAction,
  PageCell,
  PageControl,
  PageField,
  PageFlow,
  PageGroup,
  PageShot,
  PageText,
  PageView,
  Run,
  TakenValues,
} from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'
import { openCredentials, originOf, registeredNames } from '../credentials/credentials-store'
import { loadFlows, openProblem } from '../flows/flows-store'
import { stepFrame } from '../runs/shots-store'
import { readPageEvents } from './page-events'
import { centerOf, groupsAt, onlyCell, type Point } from './list-range'
import {
  cellAt,
  cellOf,
  isInList,
  rowsIn,
  otherCell,
  type ListPick,
  type PickedCell,
  type PickedList,
} from './picked-list'

export type Pick = Omit<PageField, 'list'> & {
  list?: PickedList
  text?: string | null
  rows?: ListPick['rows']
  at?: Point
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

export type KeptEdit = {
  at: number | 'open' | 'take'
  unsaved: { content: DraftContent; version: string | null; base: PageFlow | null } | null
}

export type Progress = { text: string; tone: 'done' | 'todo' | 'bad' | 'running' }

export const editorOpen = signal(false)
export const editingFlow = signal<FlowSummary | null>(null)
export const address = signal('')
export const steps = signal<Step[]>([])
export const lastPicks = signal<Pick[]>([])
export const lastGroup = signal<string | undefined>(undefined)
export const flowName = signal('')
export const flowDescription = signal('')
export const keepsShots = signal(true)
// null は、ログイン済みで飛ばした手順。編集画面を開いてから、まだ一度も撮っていない
export const shots = signal<(PageShot | null)[]>([])
// 変えた手順より後の、古くなった写真。選ぶためには使わない
const oldPhotos = signal<ReadonlyMap<Selection, string>>(new Map())
export const startedLoggedIn = signal(false)
export const selected = signal<Selection>('open')
export const copied = signal<Step['id'] | null>(null)
export const removing = signal<Step['id'] | 'take' | null>(null)
export const addingAt = signal<number | null>(null)
export const repicking = signal<number | null>(null)
export const taking = signal<Taking>({ kind: 'value' })
export const checking = signal(false)
export const checkingSince = signal(0)
const retryingLogin = signal(false)
export const previewing = signal(false)
export const savingFlow = signal(false)
export const editorError = signal('')
export const stopped = signal('')
export const draftWarning = signal('')

// shots に直接入れない: 途中で接続が切れたときに、確かめ終えた写真とみなしてしまう
const liveShots = signal<(PageShot | null)[]>([])
const checkingCount = signal(0)
const confirmed = signal(false)
export const editorId = signal<string | null>(null)
const savedDraft = signal<DraftContent | null>(null)
const savedContent = signal<DraftContent | null>(null)
const draftVersion = signal<string | null>(null)
let draftBase: PageFlow | null = null
let session = 0
let running: AbortController | null = null
let lastId = 0
let titledName = ''

const newStep = ({ fields = [], ...step }: Partial<DraftStep> & { kind: Step['kind'] }): Step => ({
  target: null,
  label: '',
  text: '',
  credential: null,
  ...step,
  picks: fields,
  id: ++lastId,
})

const stepOf = (action: PageAction): Step =>
  newStep(action.kind === 'goto' ? { kind: action.kind, text: action.url } : action)

const takingIndex = () =>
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

const isMidway = ({ kind }: Step) => kind === 'extract'

export const takesMidway = () => steps.value.some(isMidway)

// 選んでいる間は隠さない: 値をすべて外したとたんに、操作していた手順が消えてしまう
export const showsLastTake = () =>
  !takesMidway() || lastPicks.value.length > 0 || selected.value === 'take'

export function openEditor(
  flow: FlowSummary | null = null,
  draft: Draft | null = null,
  kept: KeptEdit | null = null,
) {
  stopRunning()
  openProblem.value = ''
  const saved = draft ?? flow?.definition
  editingFlow.value = flow
  address.value = saved?.url ?? ''
  flowName.value = saved?.name ?? ''
  flowDescription.value = saved?.description ?? ''
  keepsShots.value = saved?.screenshots ?? true
  titledName = ''
  steps.value = draft?.steps.map(newStep) ?? flow?.definition.actions.map(stepOf) ?? []
  lastPicks.value = saved?.fields ?? []
  lastGroup.value = saved?.group
  shots.value = []
  startedLoggedIn.value = false
  confirmed.value = false
  editorId.value = draft?.id ?? flow?.id ?? null
  savedContent.value = draftContent()
  savedDraft.value = draft && savedContent.value
  draftVersion.value = draft?.savedAt ?? null
  draftBase = draft ? draft.base : (flow?.definition ?? null)
  draftWarning.value = draft ? warnChangedFlow(draft.base, flow?.definition ?? null) : ''
  checking.value = false
  liveShots.value = []
  previewing.value = false
  savingFlow.value = false
  removing.value = null
  editorError.value = ''
  stopped.value = ''
  selected.value = 'open'
  select(flow && !draft ? 'take' : 'open')
  if (kept) restoreEdit(kept)
  oldPhotos.value = flow?.lastRun && !losesResult() ? photosOf(flow.lastRun) : new Map()
  editorOpen.value = true
}

const photoKeys = (): Selection[] => ['open', ...steps.value.map(({ id }) => id), 'take']

function photosOf(run: Run): Map<Selection, string> {
  const photos = photoKeys().map((key, index) => [key, stepFrame(run, index)?.source] as const)
  return new Map(photos.flatMap(([key, source]) => (source ? [[key, source]] : [])))
}

function rememberPhotos() {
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

// 控えをそのまま使わない: 説明の欄がない版で控えた内容が、再読み込みのあとも残っている
const withDescription = ({ url, name, description = '', ...rest }: PageFlow): PageFlow => ({
  url,
  name,
  description,
  ...rest,
})

function restoreEdit({ at, unsaved }: KeptEdit) {
  if (unsaved) {
    const { content, version, base } = unsaved
    address.value = content.url
    flowName.value = content.name
    flowDescription.value = content.description ?? ''
    keepsShots.value = content.screenshots
    steps.value = content.steps.map(newStep)
    lastPicks.value = content.fields
    lastGroup.value = content.group
    if (version !== draftVersion.value) savedDraft.value = null
    draftVersion.value = version
    draftBase = base && withDescription(base)
    draftWarning.value = warnChangedFlow(draftBase, editingFlow.value?.definition ?? null)
  }
  const selection = typeof at === 'number' ? steps.value[at]?.id : at
  if (selection !== undefined) select(selection)
}

export function currentEdit(): KeptEdit | null {
  if (!editorOpen.value) return null
  const at =
    typeof selected.value === 'number'
      ? steps.value.findIndex(({ id }) => id === selected.value)
      : selected.value
  const content = draftContent()
  const isUnchanged = isSame(content, savedContent.value)
  // 変えていない内容は控えない: 再読み込みしたときに、ほかで保存された新しい内容を隠してしまう
  return {
    at,
    unsaved: isUnchanged ? null : { content, version: draftVersion.value, base: draftBase },
  }
}

function warnChangedFlow(base: PageFlow | null, current: PageFlow | null): string {
  if (isSame(base, current)) return ''
  return current
    ? '編集を始めたあとに、元のフローが変更されました。この下書きを保存すると、その変更は消えます'
    : '元のフローがないか、画面から変更できなくなっています。保存すると、新しいフローになります'
}

function stopRunning() {
  session++
  running?.abort()
  running = null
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

export function closeEditor() {
  stopRunning()
  editorOpen.value = false
}

export function select(value: Selection) {
  selected.value = value === 'take' && !showsLastTake() ? steps.value.at(-1)!.id : value
  addingAt.value = null
  stopPicking()
  const isOnlyLists = picks.value.length > 0 && picks.value.every(isListPick)
  taking.value = isOnlyLists ? { kind: 'cells', pick: 0 } : { kind: 'value' }
}

function stopPicking() {
  repicking.value = null
}

export function toggleRepicking(index: number) {
  repicking.value = repicking.value === index ? null : index
  taking.value = { kind: 'value' }
}

export function take(next: Taking) {
  stopPicking()
  taking.value = next
}

export const isListPick = (pick: Pick): pick is Pick & ListPick => pick.list !== undefined

export const editorAlerts = () =>
  [editorError.value, draftWarning.value].filter((message) => message !== '')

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

function keepShots(index: number, chosen = shots.value[index]?.chosen ?? null) {
  shots.value = shots.value
    .slice(0, index + 1)
    .map((shot, at) => (at === index && shot ? { ...shot, chosen } : shot))
  confirmed.value = false
  stopped.value = ''
}

export function changeAddress(value: string) {
  address.value = value
  shots.value = []
  oldPhotos.value = new Map()
  confirmed.value = false
  stopped.value = ''
}

export function addStep(index: number, kind: Step['kind']) {
  const step = newStep({ kind })
  if (kind !== 'extract') keepShots(index, null)
  else if (index < shots.value.length) {
    const shot = shots.value[index]
    shots.value = shots.value.toSpliced(index, 0, shot ? { ...shot, chosen: null } : null)
  }
  steps.value = steps.value.toSpliced(index, 0, step)
  select(step.id)
}

// 前の値を残さない: 写真が変わったのに、変わる前の値が並んで見える
const forgetTaken = (step: Step): Step => ({
  ...step,
  picks: step.picks.map(({ text: _, rows: __, ...pick }) => pick),
})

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
  // 最後の取得の前に足さない: コピーした手順が末尾にならず、最後の取得のページも変わってしまう
  moveLastTakeToSteps()
  const source =
    target === 'take' ? steps.value.at(-1) : steps.value.find(({ id }) => id === target)
  if (!source) return
  // ログインの印は写さない: 印を付けられる手順は 1 つだけ
  const { endsLogin: _, retriesLogin: __, id: ___, ...rest } = forgetTaken(source)
  const copy: Step = { ...rest, id: ++lastId }
  keepShots(steps.value.length, null)
  steps.value = [...steps.value, copy]
  copied.value = copy.id
  select(copy.id)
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
  steps.value = steps.value.map((step, at) => (at === index ? { ...step, text } : step))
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
  steps.value = steps.value.map((step, at) =>
    at === index ? { ...step, text: '', credential } : step,
  )
}

export const credentialNames = () => registeredNames(editorId.value, originOf(address.value))

export function manageCredentials(stepId?: Step['id']) {
  openCredentials({
    owner: editorId.value,
    origin: originOf(address.value),
    async prepareOwner() {
      if (!editorId.value) await saveDraft()
      return editorId.value
    },
    onSaved(name) {
      const index = steps.value.findIndex(({ id }) => id === stepId)
      if (steps.value[index]?.credential === '') changeInput(index, name)
    },
  })
}

const isSameBox = (a: Box, b: Box) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

export const isChosen = (control: PageControl, shot: PageShot) =>
  shot.chosen !== null && isSameBox(control, shot.chosen)

export function chooseControl({ css, name, password, x, y, width, height }: PageControl) {
  const index = steps.value.findIndex(({ id }) => id === selected.value)
  if (index < 0 || checking.value) return
  keepShots(index, { x, y, width, height })
  steps.value = steps.value.map((step, at) =>
    at === index
      ? {
          ...step,
          target: { by: 'css', css },
          label: name,
          ...(password && { text: '', credential: step.credential ?? '' }),
        }
      : step,
  )
}

export const shownTexts = () => (isPickable() ? (shownShot()?.texts ?? []) : [])

const shownGroups = () => (isPickable() ? (shownShot()?.groups ?? []) : [])

function movedCell(
  { name, many, required }: PickedCell,
  source: PageText,
  css: string,
): PickedCell[] {
  const all = many && source.rows.find((row) => row.css === css && row.many)?.many
  const kept = { name, ...(required && { required }) }
  if (all) return [{ ...kept, css: all, many }]
  const cell = cellOf(source, css)
  return cell ? [{ ...kept, ...cell }] : []
}

const addCells = (cells: PickedCell[], added: PickedCell[]) =>
  added.reduce(
    (all, cell) => (all.some(({ css }) => css === cell.css) ? all : [...all, cell]),
    cells,
  )

function cellsWithin(css: string, before: Pick | undefined, joined: Pick[]): PickedCell[] {
  const texts = shownTexts()
  const kept = before && isListPick(before) ? before : undefined
  const moved = (kept?.list.cells ?? []).flatMap((cell, at) => {
    const source = texts.find(
      (text) => cellAt(text, kept!) === at && text.rows.some((row) => row.css === css),
    )
    return source ? movedCell(cell, source, css) : []
  })
  const added = joined.flatMap(({ name, css: place }) => {
    const source = texts.find((text) => text.css === place)
    return source ? movedCell({ name, css: '' }, source, css) : []
  })
  // 同じ範囲では作り直さない: 全部を取得する項目どうしは場所が同じで、1 つにまとまってしまう
  const cells =
    kept?.css === css ? addCells(kept.list.cells, added) : addCells([], [...moved, ...added])
  const only = cells.length ? undefined : onlyCell(css, texts)
  return only ? [{ name: '', css: only }] : cells
}

function setRange(index: number | null, css: string, at: Point) {
  const before = index === null ? undefined : picks.value[index]
  const texts = shownTexts()
  const joined = picks.value.filter(
    (pick) =>
      !pick.list &&
      texts.some((text) => text.css === pick.css && text.rows.some((row) => row.css === css)),
  )
  const cells = cellsWithin(css, before, joined)
  const isPlain = before?.list?.plain && cells.length <= 1
  const pick: Pick = {
    name: before?.name ?? '',
    css,
    list: {
      ...(before?.list?.skip && { skip: before.list.skip }),
      limit: before?.list?.limit ?? null,
      cells,
      ...(isPlain && { plain: true }),
    },
    at,
  }
  const changed = before
    ? picks.value.map((other) => (other === before ? pick : other))
    : [...picks.value, pick]
  picks.value = changed.filter((other) => !joined.includes(other))
  take({ kind: 'cells', pick: picks.value.indexOf(pick) })
}

export function chooseRange(css: string, at: Point) {
  if (taking.value.kind !== 'range') return
  const existing = picks.value.findIndex((pick) => pick.list && pick.css === css)
  setRange(taking.value.pick ?? (existing < 0 ? null : existing), css, at)
}

export function nextRange(index: number, step: 1 | -1): PageGroup | undefined {
  const pick = picks.value[index]!
  const groups = shownGroups()
  const row = groups.find(({ css }) => css === pick.css)?.rows[0]
  const point = pick.at ?? (row && centerOf(row))
  if (!point) return undefined
  const found = groupsAt(groups, point, pick.css)
  const at = found.findIndex(({ css }) => css === pick.css)
  return at < 0 ? undefined : found[at + step]
}

export function resizeRange(index: number, step: 1 | -1) {
  const group = nextRange(index, step)
  const { at } = picks.value[index]!
  const row = shownGroups().find(({ css }) => css === picks.value[index]!.css)?.rows[0]
  if (group && row) setRange(index, group.css, at ?? centerOf(row))
}

export function framedRows(): Box[] {
  if (taking.value.kind !== 'cells') return []
  const pick = picks.value[taking.value.pick]
  if (!pick?.list) return []
  const { list } = pick
  const { skip = 0, limit } = list
  const rows = shownGroups().find(({ css }) => css === pick.css)?.rows ?? []
  if (!list.cells.some(({ required }) => required))
    return rows.filter(({ index }) => index >= skip && (limit === null || index < skip + limit))
  const kept = new Set(rowsIn({ css: pick.css, list }, shownTexts()).map(([index]) => index))
  return rows.filter(({ index }) => kept.has(index))
}

function changeList(index: number, change: (list: PickedList) => PickedList) {
  picks.value = picks.value.map((pick, at) =>
    at === index && pick.list ? { ...pick, list: change(pick.list), rows: undefined } : pick,
  )
}

const countOf = (value: string): number | null => {
  const count = Number(value)
  return Number.isSafeInteger(count) && count > 0 ? count : null
}

export function limitList(index: number, value: string) {
  changeList(index, (list) => ({ ...list, limit: countOf(value) }))
}

export function skipRows(index: number, value: string) {
  const skip = countOf(value)
  changeList(index, ({ skip: _, ...list }) => ({ ...(skip !== null && { skip }), ...list }))
}

export function requireCell(index: number, cellIndex: number | null) {
  changeList(index, (list) => ({
    ...list,
    cells: list.cells.map(({ required: _, ...cell }, at) =>
      at === cellIndex ? { ...cell, required: true } : cell,
    ),
  }))
}

function moved<T>(items: T[], from: number, to: number): T[] {
  return items.toSpliced(from, 1).toSpliced(to, 0, items[from]!)
}

export function moveCell(index: number, from: number, to: number) {
  // changeList を使わない: 順番だけの変更で、確かめた値を捨ててしまう
  picks.value = picks.value.map((pick, at) =>
    at === index && pick.list
      ? {
          ...pick,
          list: { ...pick.list, cells: moved(pick.list.cells, from, to) },
          ...(pick.rows && { rows: pick.rows.map((row) => moved(row, from, to)) }),
        }
      : pick,
  )
}

export function movePick(from: number, to: number) {
  const places = moved([...picks.value.keys()], from, to)
  picks.value = moved(picks.value, from, to)
  if (repicking.value !== null) repicking.value = places.indexOf(repicking.value)
  const current = taking.value
  if (current.kind !== 'value' && current.pick !== null)
    taking.value = { ...current, pick: places.indexOf(current.pick) }
}

export function renameCell(index: number, cellIndex: number, name: string) {
  // changeList を使わない: 名前だけの変更で、確かめた値を捨ててしまう
  picks.value = picks.value.map((pick, at) =>
    at === index && pick.list
      ? {
          ...pick,
          list: {
            ...pick.list,
            cells: pick.list.cells.map((cell, position) =>
              position === cellIndex ? { ...cell, name } : cell,
            ),
          },
        }
      : pick,
  )
}

export function removeCell(index: number, cellIndex: number) {
  changeList(index, (list) => ({ ...list, cells: list.cells.toSpliced(cellIndex, 1) }))
}

export function setPlain(index: number, plain: boolean) {
  // changeList を使わない: 形だけの変更で、確かめた値を捨ててしまう
  picks.value = picks.value.map((pick, at) => {
    if (at !== index || !pick.list || (plain && pick.list.cells.length > 1)) return pick
    const { plain: _, ...list } = pick.list
    return { ...pick, list: { ...list, ...(plain && { plain }) } }
  })
}

export function toggleMany(index: number, cellIndex: number) {
  const pick = picks.value[index]!
  const css = isListPick(pick) ? otherCell(pick, cellIndex, shownTexts()) : undefined
  if (css === undefined) return
  changeList(index, (list) => {
    const { many, single: _, ...kept } = list.cells[cellIndex]!
    const cell: PickedCell = many
      ? { ...kept, css }
      : { ...kept, css, many: true, single: kept.css }
    return { ...list, cells: list.cells.with(cellIndex, cell) }
  })
}

function pickInList(index: number, pick: Pick & ListPick, source: PageText) {
  if (!isInList(source, pick)) return
  const at = cellAt(source, pick)
  const cell = cellOf(source, pick.css)!
  if (at >= 0) removeCell(index, at)
  else
    changeList(index, ({ cells, plain, ...list }) => ({
      ...list,
      cells: [...cells, { name: '', ...cell }],
      ...(plain && !cells.length && { plain }),
    }))
}

export function pickText(source: PageText) {
  const { css, text } = source
  if (taking.value.kind === 'cells') {
    const list = picks.value[taking.value.pick]
    if (list && isListPick(list)) pickInList(taking.value.pick, list, source)
    return
  }
  const index = repicking.value
  if (index !== null) {
    picks.value = picks.value.map((pick, at) => (at === index ? { ...pick, css, text } : pick))
    repicking.value = null
    return
  }
  const alone = picks.value.findIndex((pick) => !pick.list && pick.css === css)
  if (alone >= 0) removePick(alone)
  else picks.value = [...picks.value, { name: '', css, text }]
}

export function removePick(index: number) {
  stopPicking()
  picks.value = picks.value.toSpliced(index, 1)
  const current = taking.value
  if (current.kind === 'value' || current.pick === null || current.pick < index) return
  taking.value =
    current.pick === index ? { kind: 'range', pick: null } : { ...current, pick: current.pick - 1 }
}

export function renamePick(index: number, name: string) {
  picks.value = picks.value.map((pick, at) => (at === index ? { ...pick, name } : pick))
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

function missingInOperation(step: Step): string {
  if (step.kind === 'extract') return ''
  if (step.kind === 'goto') {
    if (!step.text.trim()) return 'URL を入力'
    return isPageUrl(step.text.trim()) ? '' : 'URL を直す'
  }
  if (!step.target) return '場所を選ぶ'
  if (step.kind === 'click') return ''
  if (step.credential === null) return step.text.trim() ? '' : '文字を入力'
  if (!step.credential) return 'シークレットを選ぶ'
  return credentialNames().includes(step.credential) ? '' : 'シークレットを登録'
}

const missingInStep = (step: Step) =>
  isMidway(step) ? missingInTake(step) : missingInOperation(step)

function toAction(step: Step): PageAction[] {
  const { kind, target, text, credential, endsLogin, retriesLogin, picks, group } = step
  if (kind === 'extract') return [{ kind, ...trimTake({ picks, group }) }]
  if (kind === 'goto') return [{ kind, url: normalizePageUrl(text.trim()) }]
  if (!target) return []
  if (kind === 'click')
    return [
      {
        kind,
        target,
        ...(endsLogin && { endsLogin }),
        ...(retriesLogin && { retriesLogin }),
      },
    ]
  return [credential === null ? { kind, target, text } : { kind, target, credential }]
}

const toCell = ({ single: _, ...cell }: PickedCell): PageCell => cell

const toField = ({ name, css, list }: Pick): PageField => ({
  name,
  css,
  ...(list && { list: { ...list, cells: list.cells.map(toCell) } }),
})

const trimField = ({ name, css, list }: Pick): PageField => ({
  name: name.trim(),
  css,
  ...(list && {
    list: {
      ...list,
      cells: list.cells.map((cell) => ({
        ...toCell(cell),
        name: list.plain ? '' : cell.name.trim(),
      })),
    },
  }),
})

const trimTake = ({ picks, group }: Take) => ({
  fields: picks.map(trimField),
  ...(group !== undefined && picks.length > 0 && { group: group.trim() }),
})

export function editedFlow(): PageFlow {
  return {
    url: normalizePageUrl(address.value.trim()),
    name: flowName.value.trim(),
    description: flowDescription.value.trim(),
    actions: steps.value.flatMap(toAction),
    ...trimTake(lastTake()),
    screenshots: keepsShots.value,
  }
}

const draftContent = (): DraftContent => ({
  url: address.value,
  name: flowName.value,
  description: flowDescription.value,
  steps: steps.value.map(({ id: _, picks, ...step }) => ({
    ...step,
    ...(step.kind === 'extract' && { fields: picks.map(toField) }),
  })),
  fields: lastPicks.value.map(toField),
  group: lastGroup.value,
  screenshots: keepsShots.value,
})

export const isDraftSaved = () => isSame(savedDraft.value, draftContent())

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function keepsSavedSteps(): boolean {
  const saved = editingFlow.value?.definition
  const { url, actions } = editedFlow()
  const pageChanges = (all: PageAction[]) =>
    operationsOf(all).filter(({ kind }) => kind !== 'extract')
  return (
    !!saved &&
    actions.length === steps.value.length &&
    isSame([url, pageChanges(actions)], [saved.url, pageChanges(saved.actions)])
  )
}

type Take = { picks: Pick[]; group?: string }

const lastTake = (): Take => ({ picks: lastPicks.value, group: lastGroup.value })

const allTakes = (): Take[] => [...steps.value.filter(isMidway), lastTake()]

function repeatedIn(take: Take): string[][] {
  const own = trimTake(take)
  const ids = [...keysOf(own), [own.group]].map((key) => JSON.stringify(key))
  return repeatedKeys(allTakes().map(trimTake)).filter(
    (key) => !key.includes('') && ids.includes(JSON.stringify(key)),
  )
}

export const repeatedNames = () =>
  repeatedIn({ picks: picks.value, group: group.value }).map(pathOf)

export function sameGroupSteps(): number[] {
  const name = group.value?.trim()
  const current = takingIndex() < 0 ? steps.value.length : takingIndex()
  if (!name) return []
  return [...steps.value, lastTake()].flatMap((take, index) =>
    index !== current && take.picks.length && take.group?.trim() === name ? [index + 2] : [],
  )
}

function missingInTake({ picks, group }: Take): string {
  const names = picks.map(({ name }) => name.trim())
  if (!names.length) return picks === lastPicks.value && takesMidway() ? '' : '値を選ぶ'
  if (names.includes('')) return '名前を付ける'
  if (group !== undefined && !group.trim()) return 'キーを付ける'
  if (repeatedIn({ picks, group }).length) return '名前が重複'
  const lists = picks.flatMap(({ list }) => list ?? [])
  const cellNames = lists.map(({ cells }) => cells.map(({ name }) => name.trim()))
  if (cellNames.some((names) => !names.length)) return '項目を選ぶ'
  if (lists.some(({ plain }, at) => !plain && cellNames[at]!.includes('')))
    return '項目に名前を付ける'
  return cellNames.some((names) => new Set(names).size < names.length) ? '項目の名前が重複' : ''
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
    const sentPicks = isWhole ? lastPicks.value : []
    const saved = sentPicks.filter((pick) => !pick.list).map(({ css }) => css)
    const lists = sentPicks.filter(isListPick).map(({ css, list: { skip, limit, cells } }) => ({
      css,
      skip,
      limit,
      cells: cells.map((cell) => ({
        css: cell.css,
        many: !!cell.many,
        ...(cell.required && { required: true }),
      })),
    }))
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

export function saveProblem(): string {
  if (!address.value.trim()) return 'ページの URL を入れてください'
  const incomplete = steps.value.findIndex((step) => missingInOperation(step))
  if (incomplete >= 0) return `手順 ${incomplete + 2} の設定が終わっていません`
  if (!isConfirmed() && !keepsSavedSteps())
    return stopped.value
      ? `手順 ${shots.value.length + 1} で止まりました`
      : '最初から確かめると、保存できます'
  const missing = allTakes()
    .map(missingInTake)
    .find((problem) => problem !== '')
  if (missing === '値を選ぶ') return '取得する値を選んでください'
  if (missing === '名前を付ける') return '値に名前を付けてください'
  if (missing === 'キーを付ける') return 'オブジェクトにキーを付けてください'
  if (missing === '項目を選ぶ') return '一覧の中で取得する項目を選んでください'
  if (missing === '項目に名前を付ける') return '一覧の項目に名前を付けてください'
  if (missing) return `${missing.startsWith('項目') ? '項目' : '値'}の名前が重なっています`
  return flowName.value.trim() ? '' : 'フローに名前を付けてください'
}

export function losesResult(): boolean {
  const flow = editingFlow.value
  if (!flow?.lastRun) return false
  const taken = ({ url, actions, fields, group }: PageFlow) => [
    url,
    operationsOf(actions),
    fields,
    group,
  ]
  return !isSame(taken(editedFlow()), taken(flow.definition))
}

async function removeDraft({ id, version }: { id: string; version: string }) {
  // 失敗を伝えない: フローは保存できていて、残った下書きは一覧から消せる
  await api.drafts[':id'].$delete({ param: { id }, query: { version } }).catch(console.error)
}

export async function saveDraft() {
  if (!address.value.trim() || checking.value || savingFlow.value) return
  const opened = session
  const content = draftContent()
  savingFlow.value = true
  editorError.value = ''
  try {
    const response = await api.drafts.$post({
      json: { id: editorId.value, version: draftVersion.value, base: draftBase, content },
    })
    if (isSignedOut(response)) return
    const result = await response.json()
    await loadFlows()
    if (opened !== session) return
    if ('error' in result) {
      editorError.value = result.error
      return
    }
    editorId.value = result.id
    draftVersion.value = result.savedAt
    savedContent.value = content
    savedDraft.value = content
  } catch {
    if (opened === session) editorError.value = '一時保存できませんでした'
  } finally {
    if (opened === session) savingFlow.value = false
  }
}

export async function saveFlow() {
  if (saveProblem() || checking.value || savingFlow.value) return
  const opened = session
  const flow = editingFlow.value
  const after = editedFlow()
  const draft = editorId.value &&
    draftVersion.value && { id: editorId.value, version: draftVersion.value }
  savingFlow.value = true
  editorError.value = ''
  try {
    const response = flow
      ? await api.flows[':id'].$put({
          param: { id: flow.id },
          json: { before: flow.definition, after },
        })
      : await api.flows.$post({ json: after, query: draft ? { draft: draft.id } : {} })
    if (isSignedOut(response)) return
    const result = await response.json()
    if (!('error' in result) && draft) await removeDraft(draft)
    await loadFlows()
    if ('error' in result) {
      if (opened === session) editorError.value = result.error
      return
    }
    if (opened === session) closeEditor()
  } catch {
    if (opened === session) editorError.value = '保存できませんでした'
  } finally {
    if (opened === session) savingFlow.value = false
  }
}
