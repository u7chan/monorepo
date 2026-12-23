import { signal } from 'hono/jsx/signal'
import { normalizePageUrl } from '../../shared/page-url'
import type {
  FlowSummary,
  PageAction,
  PageControl,
  PageFlow,
  PageShot,
  PageText,
} from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'
import { loadFlows } from '../flows/flows-store'

export type Pick = { name: string; css: string; text?: string | null }

export const editorOpen = signal(false)
export const editingFlow = signal<FlowSummary | null>(null)
export const address = signal('')
export const page = signal<PageShot | null>(null)
export const actions = signal<PageAction[]>([])
export const operating = signal(false)
export const filling = signal<PageControl | null>(null)
export const picks = signal<Pick[]>([])
export const repicking = signal<number | null>(null)
export const flowName = signal('')
export const openingPage = signal(false)
export const savingFlow = signal(false)
export const editorError = signal('')

const pickedUrl = signal('')
const openedActions = signal<PageAction[]>([])
let session = 0

export function openEditor(flow: FlowSummary | null = null) {
  session++
  const { url, name, fields, ...saved } = flow?.editable ?? {
    url: '',
    name: '',
    actions: [],
    fields: [],
  }
  editingFlow.value = flow
  address.value = url
  pickedUrl.value = url
  flowName.value = name
  actions.value = saved.actions
  openedActions.value = saved.actions
  picks.value = fields
  page.value = null
  setOperating(false)
  openingPage.value = false
  savingFlow.value = false
  editorError.value = ''
  editorOpen.value = true
}

export function closeEditor() {
  session++
  editorOpen.value = false
}

export function setOperating(value: boolean) {
  operating.value = value
  filling.value = null
  repicking.value = null
}

export function startRepicking(index: number) {
  setOperating(false)
  repicking.value = index
}

export async function openPage() {
  const url = address.value.trim()
  const startsOver = !editingFlow.value && normalizePageUrl(url) !== pickedUrl.value
  page.value = null
  setOperating(false)
  await visitPage(url, startsOver ? [] : actions.value, startsOver)
}

export async function reopenPage() {
  page.value = null
  setOperating(false)
  await visitPage(pickedUrl.value, actions.value)
}

export async function operate({ css, kind }: PageControl, text = '') {
  // ボタンを無効にするだけで済ませない: 古い写真の場所は、やり直した画面では別のボタンに当たる
  if (actionsChanged()) return
  const target = { by: 'css', css } as const
  const action = kind === 'fill' ? { kind, target, text } : { kind, target }
  await visitPage(pickedUrl.value, [...actions.value, action])
}

async function visitPage(url: string, nextActions: PageAction[], startsOver = false) {
  const opened = session
  const saved = startsOver ? [] : picks.value.map(({ css }) => css)
  editorError.value = ''
  openingPage.value = true
  try {
    const response = await api.pages.$post({
      json: { url, actions: nextActions, saved },
    })
    if (isSignedOut(response)) return
    const result = await response.json()
    if (opened !== session) return
    if ('error' in result) {
      editorError.value = result.error
      return
    }
    if (result.stopped !== null) {
      editorError.value = result.stopped
      return
    }
    if (startsOver) {
      picks.value = []
      flowName.value = ''
    }
    const texts = new Map(result.saved.map(({ css, text }) => [css, text]))
    picks.value = picks.value.map((pick) => ({ ...pick, text: texts.get(pick.css) ?? null }))
    pickedUrl.value = normalizePageUrl(url)
    actions.value = result.actions
    openedActions.value = result.actions
    filling.value = null
    page.value = result.shots.at(-1)!
    if (!editingFlow.value && !flowName.value) flowName.value = result.title.trim()
  } catch {
    if (opened === session) editorError.value = 'ページを開けませんでした'
  } finally {
    if (opened === session) openingPage.value = false
  }
}

export function pickText({ css, text }: PageText) {
  const index = repicking.value
  if (index !== null) {
    picks.value = picks.value.map((pick, at) => (at === index ? { ...pick, css, text } : pick))
    repicking.value = null
    return
  }
  picks.value = picks.value.some((pick) => pick.css === css)
    ? picks.value.filter((pick) => pick.css !== css)
    : [...picks.value, { name: '', css, text }]
}

export function removePick(index: number) {
  repicking.value = null
  picks.value = picks.value.filter((_, at) => at !== index)
}

export function renamePick(index: number, name: string) {
  picks.value = picks.value.map((pick, at) => (at === index ? { ...pick, name } : pick))
}

export function removeAction(index: number) {
  filling.value = null
  actions.value = actions.value.filter((_, at) => at !== index)
}

export function rewriteAction(index: number, text: string) {
  filling.value = null
  actions.value = actions.value.map((action, at) =>
    at === index && action.kind === 'fill' ? { ...action, text } : action,
  )
}

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export const actionsChanged = () => !isSame(actions.value, openedActions.value)

function editedFlow(): PageFlow {
  return {
    url: pickedUrl.value,
    name: flowName.value.trim(),
    actions: actions.value,
    fields: picks.value.map(({ name, css }) => ({ name: name.trim(), css })),
  }
}

export function saveProblem(): string {
  const { name, fields } = editedFlow()
  const names = fields.map((field) => field.name)
  if (actions.value.some((action) => action.kind === 'fill' && !action.text.trim()))
    return '入力する文字を書いてください'
  if (actionsChanged()) return '操作を変えたので、開き直して確かめてください'
  if (normalizePageUrl(address.value.trim()) !== pickedUrl.value)
    return '「開く」を押して、ページを確かめてください'
  if (!names.length)
    return page.value ? '写真から値を選んでください' : 'ページを開いて、値を選んでください'
  if (names.includes('')) return '値に名前を付けてください'
  if (new Set(names).size < names.length) return '値の名前が重なっています'
  return name ? '' : 'フローに名前を付けてください'
}

export function losesResult(): boolean {
  const flow = editingFlow.value
  if (!flow?.editable || !flow.lastRun) return false
  const { name: _, ...edited } = editedFlow()
  const { name: __, ...before } = flow.editable
  return !isSame(edited, before)
}

export async function saveFlow() {
  if (saveProblem()) return
  const opened = session
  const flow = editingFlow.value
  const after = editedFlow()
  savingFlow.value = true
  editorError.value = ''
  try {
    const response = flow?.editable
      ? await api.flows[':id'].$put({
          param: { id: flow.id },
          json: { before: flow.editable, after },
        })
      : await api.flows.$post({ json: after })
    if (isSignedOut(response)) return
    const result = await response.json()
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
