import { signal } from 'hono/jsx/signal'
import type { FlowList, FlowSummary, Run } from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'

export const flowList = signal<FlowList | null>(null)
export const runningRun = signal<Run | null>(null)
export const errorMessage = signal('')
export const deleting = signal<{ kind: 'flow' | 'draft'; id: string; name: string } | null>(null)

export const editableFlow = (id: string): FlowSummary | null =>
  flowList.value?.flows.find((flow) => flow.id === id && flow.editable) ?? null

export async function loadFlows() {
  try {
    const response = await api.flows.$get()
    if (isSignedOut(response)) return
    if (!response.ok) throw new Error(String(response.status))
    flowList.value = await response.json()
    errorMessage.value = ''
  } catch {
    errorMessage.value = 'フローの一覧を取得できません'
  }
}

export async function startRun(id: string) {
  try {
    const response = await api.flows[':id'].run.$post({ param: { id } })
    if (isSignedOut(response)) return
    const result = await response.json()
    errorMessage.value = 'error' in result ? result.error : ''
  } catch {
    errorMessage.value = '実行を始められませんでした'
  }
}

export async function confirmDeletion() {
  if (!deleting.value) return
  const { kind, id } = deleting.value
  deleting.value = null
  try {
    const target = kind === 'flow' ? api.flows : api.drafts
    const response = await target[':id'].$delete({ param: { id } })
    if (isSignedOut(response)) return
    const result = await response.json()
    await loadFlows()
    if ('error' in result) errorMessage.value = result.error
  } catch {
    errorMessage.value = '削除できませんでした'
  }
}

export function watchRuns() {
  const events = new EventSource('/api/events')
  events.onmessage = async ({ data }) => {
    const run: Run | null = JSON.parse(data)
    if (run) {
      runningRun.value = run
      return
    }
    const finishedRun = runningRun.value
    await loadFlows()
    if (runningRun.value === finishedRun) runningRun.value = null
  }
}
