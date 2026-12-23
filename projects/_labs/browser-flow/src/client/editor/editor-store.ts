import { signal } from 'hono/jsx/signal'
import type { PageText, PageView } from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'
import { loadFlows } from '../flows/flows-store'

export type Pick = { source: PageText; name: string }

export const editorOpen = signal(false)
export const page = signal<(PageView & { url: string }) | null>(null)
export const picks = signal<Pick[]>([])
export const flowName = signal('')
export const openingPage = signal(false)
export const savingFlow = signal(false)
export const editorError = signal('')

function reset() {
  page.value = null
  picks.value = []
  flowName.value = ''
  editorError.value = ''
}

export function openEditor() {
  reset()
  editorOpen.value = true
}

export function closeEditor() {
  editorOpen.value = false
}

export async function openPage(url: string) {
  reset()
  openingPage.value = true
  try {
    const response = await api.pages.$post({ json: { url } })
    if (isSignedOut(response)) return
    const result = await response.json()
    if ('error' in result) editorError.value = result.error
    else {
      page.value = { ...result, url }
      flowName.value = result.title.trim()
    }
  } catch {
    editorError.value = 'ページを開けませんでした'
  } finally {
    openingPage.value = false
  }
}

export function togglePick(source: PageText) {
  picks.value = picks.value.some((pick) => pick.source === source)
    ? picks.value.filter((pick) => pick.source !== source)
    : [...picks.value, { source, name: '' }]
}

export function renamePick(source: PageText, name: string) {
  picks.value = picks.value.map((pick) => (pick.source === source ? { source, name } : pick))
}

export function saveProblem(): string {
  const names = picks.value.map(({ name }) => name.trim())
  if (!names.length) return '写真から値を選んでください'
  if (names.includes('')) return '値に名前を付けてください'
  if (new Set(names).size < names.length) return '値の名前が重なっています'
  return flowName.value.trim() ? '' : 'フローに名前を付けてください'
}

export async function saveFlow() {
  if (!page.value || saveProblem()) return
  savingFlow.value = true
  editorError.value = ''
  try {
    const response = await api.flows.$post({
      json: {
        url: page.value.url,
        name: flowName.value,
        fields: picks.value.map(({ source, name }) => ({ name, css: source.css })),
      },
    })
    if (isSignedOut(response)) return
    const result = await response.json()
    if ('error' in result) {
      editorError.value = result.error
      return
    }
    await loadFlows()
    closeEditor()
  } catch {
    editorError.value = '保存できませんでした'
  } finally {
    savingFlow.value = false
  }
}
