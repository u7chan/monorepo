import { effect } from 'hono/jsx/signal'
import { closeCredentials } from '../credentials/credentials-store'
import { deleting, editableFlow, exporting, flowList, openProblem } from '../flows/flows-store'
import { closeImport } from '../flows/import-store'
import { closeMcp } from '../mcp/mcp-store'
import { closeShots } from '../runs/shots-store'
import {
  closeEditor,
  currentEdit,
  editorId,
  editorOpen,
  openEditor,
  type KeptEdit,
} from './editor-store'

const newPath = '/edit/new'

const editorPath = () => (editorOpen.value ? `/edit/${editorId.value ?? 'new'}` : '/')

function openFromUrl() {
  closeCredentials()
  deleting.value = null
  exporting.value = null
  closeImport()
  closeMcp()
  closeShots()
  openProblem.value = ''
  const path = location.pathname
  const id = /^\/edit\/([^/]+)$/.exec(path)?.[1]
  if (!id) return closeEditor()
  const kept: KeptEdit | null = JSON.parse(sessionStorage.getItem(path) ?? 'null')
  if (path === newPath) return openEditor(null, null, kept)
  const flow = editableFlow(id)
  const draft = flowList.value?.drafts.find((item) => item.id === id) ?? null
  if (flow || draft) return openEditor(flow, draft, kept)
  history.replaceState(null, '', '/')
  closeEditor()
  openProblem.value = 'このフローは開けません。削除されたか、画面から編集できないフローです'
}

function followEditor() {
  const path = editorPath()
  const before = location.pathname
  if (path === before) return
  sessionStorage.removeItem(before)
  if (path !== '/' && before === newPath) history.replaceState(null, '', path)
  else history.pushState(null, '', path)
}

export function syncEditorUrl() {
  // 一覧を取れていないときに始めない: 開けないフローと見なして、URL を捨ててしまう
  if (!flowList.value) return
  openFromUrl()
  addEventListener('popstate', openFromUrl)
  effect(followEditor)
  // history.state や pagehide で控えない: 入力した直後の再読み込みに間に合わず、変更が消える
  effect(() => {
    const edit = currentEdit()
    if (edit) sessionStorage.setItem(editorPath(), JSON.stringify(edit))
  })
}
