import { signal } from 'hono/jsx/signal'
import type { FlowPreview } from '../../shared/types'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'
import { loadFlows } from './flows-store'

export type ImportItem = {
  file: string
  source: string
  preview: FlowPreview | null
  error: string
}

export const importing = signal<ImportItem[] | null>(null)
export const sendingImport = signal(false)

export const readyItems = (): ImportItem[] =>
  importing.value?.filter(({ preview, error }) => preview && !error) ?? []

async function checkFile(file: File): Promise<ImportItem> {
  const item = { file: file.name, source: '', preview: null }
  try {
    const source = await file.text()
    const response = await api.imports.check.$post({ json: { source } })
    if (isSignedOut(response)) return { ...item, error: 'ログインし直してください' }
    const result = await response.json()
    return 'error' in result
      ? { ...item, error: result.error }
      : { ...item, source, preview: result, error: '' }
  } catch {
    return { ...item, error: 'ファイルを確かめられませんでした' }
  }
}

export async function chooseFiles(files: File[]) {
  if (files.length) importing.value = await Promise.all(files.map(checkFile))
}

export function closeImport() {
  importing.value = null
}

async function send(item: ImportItem): Promise<ImportItem | null> {
  try {
    const response = await api.imports.$post({ json: { source: item.source } })
    if (isSignedOut(response)) return item
    const result = await response.json()
    return 'error' in result ? { ...item, error: result.error } : null
  } catch {
    return { ...item, error: '追加できませんでした' }
  }
}

export async function confirmImport() {
  if (sendingImport.value) return
  sendingImport.value = true
  const chosen = importing.value
  const failed: ImportItem[] = []
  for (const item of readyItems()) {
    const rest = await send(item)
    if (rest) failed.push(rest)
  }
  await loadFlows()
  // 失敗した分だけを残す: 追加できた分まで残すと、もう一度押したときに二重に追加される
  const added = importing.value === chosen ? [] : (importing.value ?? [])
  const rest = [...failed, ...added]
  importing.value = rest.length ? rest : null
  sendingImport.value = false
}
