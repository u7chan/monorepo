import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { validator } from 'hono/validator'
import type { Draft, DraftContent, DraftStep, FlowProblem, PageFlow } from '../shared/types'
import { createQueue, newId, replaceFile } from './files'
import { readTarget } from './flows/actions'
import { idPattern, readPageFlow } from './flows/definition'
import { isGroup, readFields } from './flows/fields'

const isString = (value: unknown): value is string => typeof value === 'string'

function readStep(value: DraftStep | undefined): DraftStep | null {
  const { kind, target, label, text, credential = null, endsLogin } = value ?? {}
  if (kind === 'extract') {
    const fields = readFields(value?.fields)
    const group = value?.group
    if (!fields || !isGroup(group)) return null
    const empty = { target: null, label: '', text: '', credential: null }
    return { kind, ...empty, fields, ...(group !== undefined && { group }) }
  }
  if (kind === 'goto')
    return isString(text) ? { kind, target: null, label: '', text, credential: null } : null
  if ((kind !== 'click' && kind !== 'fill') || !isString(label) || !isString(text)) return null
  if (credential !== null && !isString(credential)) return null
  const rest = {
    label,
    text,
    credential,
    ...(kind === 'click' && endsLogin === true && { endsLogin }),
  }
  if (target === null) return { kind, target, ...rest }
  const place = readTarget(target)
  return place && { kind, target: place, ...rest }
}

function readContent(body: DraftContent | undefined): DraftContent | null {
  const { url, name, description = '', steps, group, screenshots = true } = body ?? {}
  if (!isString(url) || !url.trim() || !isString(name)) return null
  if (!isString(description) || typeof screenshots !== 'boolean') return null
  const fields = readFields(body?.fields)
  if (!Array.isArray(steps) || !fields || !isGroup(group)) return null
  const readSteps = steps.map(readStep).filter((step) => step !== null)
  if (readSteps.length < steps.length) return null
  return {
    url,
    name,
    description,
    steps: readSteps,
    fields,
    ...(group !== undefined && { group }),
    screenshots,
  }
}

type DraftRequest = {
  id: string | null
  version: string | null
  base: PageFlow | null
  content: DraftContent
}

export const validateDraft = validator('json', (body: DraftRequest, c) => {
  const { id = null, version = null } = body ?? {}
  const base = body?.base ? readPageFlow(body.base) : null
  const content = readContent(body?.content)
  if (
    !content ||
    (body.base && !base) ||
    (id !== null && !(isString(id) && idPattern.test(id))) ||
    (version !== null && !isString(version))
  )
    return c.json({ error: '一時保存する内容が正しくありません' }, 400)
  return { id, version, base, content }
})

export const validateDraftVersion = validator('query', ({ version }, c) =>
  isString(version) ? { version } : c.json({ error: '下書きの版を指定してください' }, 400),
)

export const validateDraftSource = validator('query', ({ draft }): { draft?: string } =>
  isString(draft) && idPattern.test(draft) ? { draft } : {},
)

export class DraftConflictError extends Error {}

function parseDraft(id: string, source: string): Draft | null {
  try {
    const value = JSON.parse(source) as Draft
    const content = readContent(value)
    if (!content || !isString(value.savedAt) || Number.isNaN(Date.parse(value.savedAt))) return null
    return { ...content, id, savedAt: value.savedAt, base: readPageFlow(value.base ?? undefined) }
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

export function createDrafts(dataDir: string) {
  const dir = join(dataDir, 'drafts')
  const pathOf = (id: string) => join(dir, `${id}.json`)
  const inOrder = createQueue()

  async function read(id: string): Promise<Draft | FlowProblem | null> {
    const broken = { file: `drafts/${id}.json`, message: '下書きを読めません' }
    try {
      return parseDraft(id, await readFile(pathOf(id), 'utf8')) ?? broken
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : broken
    }
  }

  async function readVersion(id: string, version: string | null): Promise<Draft | null> {
    const draft = await read(id)
    if (draft && 'message' in draft) throw new DraftConflictError(`${draft.file}: ${draft.message}`)
    if (draft && draft.savedAt !== version)
      throw new DraftConflictError(
        '別の画面で、この下書きが更新されました。一覧に戻って、新しい下書きを確かめてください',
      )
    return draft
  }

  async function list(): Promise<{ drafts: Draft[]; problems: FlowProblem[] }> {
    let files: string[]
    try {
      files = await readdir(dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { drafts: [], problems: [] }
      throw error
    }
    const ids = files.filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5))
    const results = (await Promise.all(ids.sort().map(read))).filter((result) => result !== null)
    return {
      drafts: results
        .filter((result) => 'savedAt' in result)
        .sort((a, b) => b.savedAt.localeCompare(a.savedAt)),
      problems: results.filter((result) => 'message' in result),
    }
  }

  const save = ({ id, version, base, content }: DraftRequest) =>
    inOrder(async () => {
      const before = id && (await readVersion(id, version))
      if (version !== null && !before)
        throw new DraftConflictError(
          'この下書きは、別の画面で削除されたか、フローとして保存されました。一覧に戻って確かめてください',
        )
      // 時刻だけで決めない: 同じミリ秒の保存が同じ版になり、更新を見落とす
      const time = Math.max(Date.now(), before ? Date.parse(before.savedAt) + 1 : 0)
      const draft: Draft = {
        ...content,
        id: id ?? newId(),
        savedAt: new Date(time).toISOString(),
        base,
      }
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await replaceFile(pathOf(draft.id), JSON.stringify(draft, null, 2))
      return { id: draft.id, savedAt: draft.savedAt }
    })

  const remove = (id: string) => inOrder(() => rm(pathOf(id), { force: true }))

  const removeVersion = (id: string, version: string) =>
    inOrder(async () => {
      if (idPattern.test(id) && (await readVersion(id, version))) await rm(pathOf(id))
    })

  return { list, save, remove, removeVersion }
}
