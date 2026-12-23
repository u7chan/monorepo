import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validator } from 'hono/validator'
import { stringify } from 'yaml'
import type { NewFlow } from '../../shared/types'
import { FlowDefinitionError, parseFlow } from './definition'

export class FlowStorageError extends Error {}

const isText = (value: unknown): value is string => typeof value === 'string' && !!value.trim()

export const validateNewFlow = validator('json', (body: NewFlow, c) => {
  const { url, name, fields } = body ?? {}
  if (
    isText(url) &&
    isText(name) &&
    Array.isArray(fields) &&
    fields.every((field) => isText(field?.name) && isText(field?.css))
  )
    return { url, name, fields }
  return c.json({ error: '名前と取得する値を入力してください' }, 400)
})

async function changeFiles(change: () => Promise<unknown>) {
  try {
    await change()
  } catch (error) {
    if (!['EROFS', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? ''))
      throw error
    throw new FlowStorageError('フローを置くフォルダーに書き込めません')
  }
}

export async function saveFlow(dir: string, { url, name, fields }: NewFlow): Promise<string> {
  const page = URL.parse(url)
  if (!page) throw new FlowDefinitionError('URL が正しくありません')
  const targets = new Map(fields.map((field) => [field.name.trim(), { css: field.css }]))
  if (targets.size < fields.length) throw new FlowDefinitionError('値の名前が重なっています')
  const site = page.hostname.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const id = `${site}-${crypto.randomUUID().slice(0, 8)}`
  const source = stringify({
    id,
    name: name.trim(),
    baseUrl: page.origin,
    steps: [{ goto: page.pathname + page.search + page.hash }, { extract: targets }],
  })
  parseFlow(source)
  await changeFiles(async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(join(dir, `${id}.yaml`), source, { flag: 'wx', mode: 0o600 })
  })
  return id
}

export async function deleteFlow(dir: string, file: string) {
  await changeFiles(() => rm(join(dir, file)))
}
