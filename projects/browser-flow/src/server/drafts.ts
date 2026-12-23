import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { validator } from 'hono/validator'
import type { Draft, DraftContent, DraftStep } from '../shared/types'
import { replaceFile } from './files'
import { readActions } from './flows/actions'
import { idPattern } from './flows/definition'

const isString = (value: unknown): value is string => typeof value === 'string'

function readStep(value: DraftStep | undefined): DraftStep | null {
  const { kind, target, label, text } = value ?? {}
  if ((kind !== 'click' && kind !== 'fill') || !isString(label) || !isString(text)) return null
  if (target === null) return { kind, target, label, text }
  const action = target && readActions([{ kind: 'click', target }])?.[0]
  return action ? { kind, target: action.target, label, text } : null
}

function readContent(body: DraftContent | undefined): DraftContent | null {
  const { url, name, steps, fields } = body ?? {}
  if (!isString(url) || !url.trim() || !isString(name)) return null
  if (!Array.isArray(steps) || !Array.isArray(fields)) return null
  const readSteps = steps.map(readStep).filter((step) => step !== null)
  if (readSteps.length < steps.length) return null
  if (!fields.every((field) => isString(field?.name) && isString(field?.css))) return null
  return { url, name, steps: readSteps, fields: fields.map(({ name, css }) => ({ name, css })) }
}

export const validateDraft = validator(
  'json',
  (body: { id: string | null; content: DraftContent }, c) => {
    const id = body?.id ?? null
    const content = readContent(body?.content)
    return content && (id === null || (isString(id) && idPattern.test(id)))
      ? { id, content }
      : c.json({ error: '一時保存する内容が正しくありません' }, 400)
  },
)

export function createDrafts(dataDir: string) {
  const dir = join(dataDir, 'drafts')
  const pathOf = (id: string) => join(dir, `${id}.json`)

  async function list(): Promise<Draft[]> {
    let files: string[]
    try {
      files = await readdir(dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const drafts = await Promise.all(
      files
        .filter((file) => file.endsWith('.json'))
        .map(async (file): Promise<Draft> => JSON.parse(await readFile(join(dir, file), 'utf8'))),
    )
    return drafts.sort((a, b) => b.savedAt.localeCompare(a.savedAt))
  }

  async function save(id: string | null, content: DraftContent): Promise<string> {
    const draft: Draft = {
      ...content,
      id: id ?? crypto.randomUUID(),
      savedAt: new Date().toISOString(),
    }
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await replaceFile(pathOf(draft.id), JSON.stringify(draft, null, 2))
    return draft.id
  }

  async function remove(id: string) {
    if (idPattern.test(id)) await rm(pathOf(id), { force: true })
  }

  return { list, save, remove }
}
