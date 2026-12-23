import { signal } from 'hono/jsx/signal'
import { normalizePageUrl } from '../../shared/page-url'
import type { FlowSummary, PageFlow, PageText, PageView } from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'
import { loadFlows } from '../flows/flows-store'

export type Pick = { name: string; css: string; text?: string | null }

export const editorOpen = signal(false)
export const editingFlow = signal<FlowSummary | null>(null)
export const address = signal('')
export const page = signal<PageView | null>(null)
export const picks = signal<Pick[]>([])
export const repicking = signal<number | null>(null)
export const flowName = signal('')
export const openingPage = signal(false)
export const savingFlow = signal(false)
export const editorError = signal('')

const pickedUrl = signal('')
let session = 0

export function openEditor(flow: FlowSummary | null = null) {
  session++
  const { url, name, fields } = flow?.editable ?? { url: '', name: '', fields: [] }
  editingFlow.value = flow
  address.value = url
  pickedUrl.value = url
  flowName.value = name
  picks.value = fields
  page.value = null
  repicking.value = null
  openingPage.value = false
  savingFlow.value = false
  editorError.value = ''
  editorOpen.value = true
}

export function closeEditor() {
  session++
  editorOpen.value = false
}

export async function openPage() {
  const opened = session
  const url = address.value.trim()
  page.value = null
  repicking.value = null
  editorError.value = ''
  if (!editingFlow.value) {
    picks.value = []
    flowName.value = ''
  }
  openingPage.value = true
  try {
    const response = await api.pages.$post({
      json: { url, saved: picks.value.map(({ css }) => css) },
    })
    if (isSignedOut(response)) return
    const result = await response.json()
    if (opened !== session) return
    if ('error' in result) {
      editorError.value = result.error
      return
    }
    const texts = new Map(result.saved.map(({ css, text }) => [css, text]))
    picks.value = picks.value.map((pick) => ({ ...pick, text: texts.get(pick.css) ?? null }))
    pickedUrl.value = normalizePageUrl(url)
    page.value = result
    if (!editingFlow.value) flowName.value = result.title.trim()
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

function editedFlow(): PageFlow {
  return {
    url: pickedUrl.value,
    name: flowName.value.trim(),
    fields: picks.value.map(({ name, css }) => ({ name: name.trim(), css })),
  }
}

export function saveProblem(): string {
  const { name, fields } = editedFlow()
  const names = fields.map((field) => field.name)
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
  const { url, fields } = editedFlow()
  return (
    url !== flow.editable.url || JSON.stringify(fields) !== JSON.stringify(flow.editable.fields)
  )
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
