import { signal } from 'hono/jsx/signal'
import { arrange } from '../../shared/flow-order'
import type { FlowList, FlowSummary, Run } from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'

type Deletion = { id: string; name: string } & (
  { kind: 'flow' } | { kind: 'draft'; version: string }
)

export const flowList = signal<FlowList | null>(null)
export const runningRun = signal<Run | null>(null)
export const stoppingId = signal<string | null>(null)
export const errorMessage = signal('')
export const openProblem = signal('')
export const exporting = signal<{ id: string; name: string } | null>(null)
export const deleting = signal<Deletion | null>(null)

const lastCheckMs = 700

export const moveNotice = signal('')
const movedOrder = signal<string[] | null>(null)
let savingOrder = Promise.resolve()

export const shownFlows = (): FlowSummary[] =>
  arrange(flowList.value?.flows ?? [], movedOrder.value ?? [])

export const savedFlow = (id: string): FlowSummary | null =>
  flowList.value?.flows.find((flow) => flow.id === id) ?? null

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

async function saveOrder(ids: string[]) {
  if (movedOrder.value !== ids) return
  try {
    const response = await api['flow-order'].$put({ json: { ids } })
    if (isSignedOut(response)) return
    if (!response.ok) throw new Error(String(response.status))
    await loadFlows()
  } catch {
    if (movedOrder.value === ids) errorMessage.value = '並び順を保存できませんでした'
  } finally {
    if (movedOrder.value === ids) movedOrder.value = null
  }
}

export function moveFlow(id: string, to: number): Promise<void> {
  const flows = shownFlows()
  const from = flows.findIndex((flow) => flow.id === id)
  if (from < 0 || from === to) return savingOrder
  const ids = flows.map((flow) => flow.id)
  const order = ids.toSpliced(from, 1).toSpliced(to, 0, id)
  movedOrder.value = order
  moveNotice.value = `「${flows[from]!.name}」を ${to + 1} 番目に移動しました`
  savingOrder = savingOrder.then(() => saveOrder(order))
  return savingOrder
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

export async function stopRun({ id }: Run) {
  if (!id || stoppingId.value === id) return
  stoppingId.value = id
  try {
    const response = await api.runs[':id'].$delete({ param: { id } })
    if (isSignedOut(response)) return
    // 404 は伝えない: 押す直前に終わっていて、結果はすぐに一覧へ出る
    if (!response.ok && response.status !== 404) throw new Error()
  } catch {
    if (stoppingId.value === id) stoppingId.value = null
    errorMessage.value = '中止できませんでした'
  }
}

export async function forgetLogin(id: string) {
  try {
    const response = await api.flows[':id'].login.$delete({ param: { id } })
    if (isSignedOut(response)) return
    const result = await response.json()
    await loadFlows()
    if ('error' in result) errorMessage.value = result.error
  } catch {
    errorMessage.value = 'ログアウトできませんでした'
  }
}

export async function confirmDeletion() {
  if (!deleting.value) return
  const target = deleting.value
  const param = { id: target.id }
  deleting.value = null
  try {
    const response =
      target.kind === 'flow'
        ? await api.flows[':id'].$delete({ param })
        : await api.drafts[':id'].$delete({ param, query: { version: target.version } })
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
    if (runningRun.value !== finishedRun) return
    const lastRun = finishedRun && savedFlow(finishedRun.flowId)?.lastRun
    // 状態だけで決めない: 一覧を読み直せなかったときは、前回の実行の結果が残っている
    if (finishedRun && lastRun?.id === finishedRun.id && lastRun?.status === 'succeeded') {
      // すぐに消さない: 最後の手順に印が付くところが、一度も見えない
      const shown: Run = { ...finishedRun, status: 'succeeded', step: finishedRun.steps.length - 1 }
      runningRun.value = shown
      await new Promise((resolve) => setTimeout(resolve, lastCheckMs))
      if (runningRun.value !== shown) return
    }
    runningRun.value = null
  }
}
