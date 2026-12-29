import { signal } from 'hono/jsx/signal'
import { sourceOfValues } from '../../shared/login'
import type { Draft, DraftContent, FlowSummary, PageFlow } from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'
import { openCredentials, originOf } from '../credentials/credentials-store'
import { loadFlows, openProblem } from '../flows/flows-store'
import {
  type Step,
  editorId,
  address,
  steps,
  lastPicks,
  lastGroup,
  shots,
  oldPhotos,
  stopped,
  selected,
  editorError,
  savingFlow,
  newStep,
  stepOf,
  photosOf,
  select,
  isConfirmed,
} from './steps-store'
import {
  flowName,
  flowDescription,
  keepsShots,
  editingFlow,
  missingInOperation,
  editedFlow,
  draftContent,
  isSame,
  keepsSavedSteps,
  allTakes,
  missingInTake,
} from './flow-content'
import { checking, session, stopRunning, resetChecks } from './check-store'
import { removing, changeInput } from './step-edits-store'

export type KeptEdit = {
  at: number | 'open' | 'take'
  unsaved: { content: DraftContent; version: string | null; base: PageFlow | null } | null
}

export const editorOpen = signal(false)
export const draftWarning = signal('')
const savedDraft = signal<DraftContent | null>(null)
const savedContent = signal<DraftContent | null>(null)
const draftVersion = signal<string | null>(null)
let draftBase: PageFlow | null = null

export function openEditor(
  flow: FlowSummary | null = null,
  draft: Draft | null = null,
  kept: KeptEdit | null = null,
) {
  resetChecks()
  openProblem.value = ''
  const saved = draft ?? flow?.definition
  editingFlow.value = flow
  address.value = saved?.url ?? ''
  flowName.value = saved?.name ?? ''
  flowDescription.value = saved?.description ?? ''
  keepsShots.value = saved?.screenshots ?? true
  steps.value = draft?.steps.map(newStep) ?? flow?.definition.actions.map(stepOf) ?? []
  lastPicks.value = saved?.fields ?? []
  lastGroup.value = saved?.group
  shots.value = []
  editorId.value = draft?.id ?? flow?.id ?? null
  savedContent.value = draftContent()
  savedDraft.value = draft && savedContent.value
  draftVersion.value = draft?.savedAt ?? null
  draftBase = draft ? draft.base : (flow?.definition ?? null)
  draftWarning.value = draft ? warnChangedFlow(draft.base, flow?.definition ?? null) : ''
  savingFlow.value = false
  removing.value = null
  editorError.value = ''
  selected.value = 'open'
  select(flow && !draft ? 'take' : 'open')
  if (kept) restoreEdit(kept)
  oldPhotos.value = flow?.lastRun && !losesResult() ? photosOf(flow.lastRun) : new Map()
  editorOpen.value = true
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

export function closeEditor() {
  stopRunning()
  editorOpen.value = false
}

export const editorAlerts = () =>
  [editorError.value, draftWarning.value].filter((message) => message !== '')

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

export const isDraftSaved = () => isSame(savedDraft.value, draftContent())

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
  return !isSame(sourceOfValues(editedFlow()), sourceOfValues(flow.definition))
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
