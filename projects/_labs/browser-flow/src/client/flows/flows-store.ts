import { signal } from 'hono/jsx/signal'
import type { FlowList, FlowSummary, Run } from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'

export const flowList = signal<FlowList | null>(null)
export const runningRun = signal<Run | null>(null)
export const freshRunStartedAt = signal<string | null>(null)
export const errorMessage = signal('')
export const deletingFlow = signal<FlowSummary | null>(null)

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

export async function deleteFlow(id: string) {
  deletingFlow.value = null
  try {
    const response = await api.flows[':id'].$delete({ param: { id } })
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
    if (finishedRun) freshRunStartedAt.value = finishedRun.startedAt
    if (runningRun.value === finishedRun) runningRun.value = null
  }
}
