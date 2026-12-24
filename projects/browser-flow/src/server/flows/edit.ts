import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validator } from 'hono/validator'
import { stringify } from 'yaml'
import { normalizePageUrl } from '../../shared/page-url'
import type { FlowChange, PageFlow } from '../../shared/types'
import { newId, replaceFile } from '../files'
import { actionSource, readActions, toAction } from './actions'
import { FlowDefinitionError, parseFlow, type Flow } from './definition'

export class FlowStorageError extends Error {}

const isText = (value: unknown): value is string => typeof value === 'string' && !!value.trim()

const missingInput = '名前と取得する値を入力してください'

export function readPageFlow(body: PageFlow | undefined): PageFlow | null {
  const { url, name, description = '', fields, screenshots = true } = body ?? {}
  const actions = readActions(body?.actions)
  if (
    actions &&
    isText(url) &&
    isText(name) &&
    typeof description === 'string' &&
    typeof screenshots === 'boolean' &&
    Array.isArray(fields) &&
    fields.every((field) => isText(field?.name) && isText(field?.css))
  )
    return {
      url: normalizePageUrl(url),
      name: name.trim(),
      description: description.trim(),
      actions,
      fields: fields.map((field) => ({ name: field.name.trim(), css: field.css })),
      screenshots,
    }
  return null
}

export const validatePageFlow = validator(
  'json',
  (body: PageFlow, c) => readPageFlow(body) ?? c.json({ error: missingInput }, 400),
)

export const validateFlowChange = validator('json', (body: FlowChange, c) => {
  const before = readPageFlow(body?.before)
  const after = readPageFlow(body?.after)
  return before && after ? { before, after } : c.json({ error: missingInput }, 400)
})

async function changeFiles(change: () => Promise<unknown>) {
  try {
    await change()
  } catch (error) {
    const { code = '' } = error as NodeJS.ErrnoException
    if (code === 'EEXIST')
      throw new FlowStorageError(
        '同じ ID の YAML があります。YAML を直すか、別の場所に移してください',
      )
    if (!['EROFS', 'EACCES', 'EPERM'].includes(code)) throw error
    throw new FlowStorageError('フローを置くフォルダーに書き込めません')
  }
}

function pageFlowSource(id: string, pageFlow: PageFlow): string {
  const { url, name, description, actions, fields, screenshots } = pageFlow
  const page = URL.parse(url)
  if (!page) throw new FlowDefinitionError('URL が正しくありません')
  // Map のまま書き出さない: 数字だけの名前は読み込むと順番が変わり、同じ内容に戻らない
  const targets = Object.fromEntries(fields.map((field) => [field.name, { css: field.css }]))
  if (Object.keys(targets).length < fields.length)
    throw new FlowDefinitionError('値の名前が重なっています')
  const source = stringify({
    id,
    name,
    ...(description && { description }),
    baseUrl: page.origin,
    ...(!screenshots && { screenshots }),
    steps: [
      { goto: page.pathname + page.search + page.hash },
      ...actions.map(actionSource),
      { extract: targets },
    ],
  })
  parseFlow(source)
  return source
}

export function toPageFlow(flow: Flow, source: string): PageFlow | null {
  const [goto, ...rest] = flow.steps
  const extract = rest.pop()
  if (goto?.kind !== 'goto' || extract?.kind !== 'extract') return null
  const actions = rest.flatMap((step) => toAction(step) ?? [])
  if (actions.length < rest.length) return null
  const fields = [...extract.fields].flatMap(([name, { target }]) =>
    target.by === 'css' ? [{ name, css: target.css }] : [],
  )
  const { name, description, screenshots } = flow
  const url = flow.baseUrl + goto.path
  const pageFlow = readPageFlow({ url, name, description, actions, fields, screenshots })
  if (!pageFlow) return null
  // 手順の形だけで決めない: 手書きのコメントや type: number が、保存すると消える
  try {
    return pageFlowSource(flow.id, pageFlow) === source ? pageFlow : null
  } catch (error) {
    if (error instanceof FlowDefinitionError) return null
    throw error
  }
}

export async function writeNewFlow(dir: string, id: string, source: string) {
  await changeFiles(async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(join(dir, `${id}.yaml`), source, { flag: 'wx', mode: 0o600 })
  })
}

export async function saveFlow(dir: string, pageFlow: PageFlow, id = newId()): Promise<string> {
  await writeNewFlow(dir, id, pageFlowSource(id, pageFlow))
  return id
}

export async function updateFlow(
  dir: string,
  { id, file }: { id: string; file: string },
  pageFlow: PageFlow,
) {
  const source = pageFlowSource(id, pageFlow)
  await changeFiles(() => replaceFile(join(dir, file), source))
}

export async function deleteFlow(dir: string, file: string) {
  await changeFiles(() => rm(join(dir, file)))
}
