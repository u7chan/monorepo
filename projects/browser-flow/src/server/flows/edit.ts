import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validator } from 'hono/validator'
import type { FlowChange, PageFlow } from '../../shared/types'
import { newId, replaceFile } from '../files'
import { checkFlow, readPageFlow } from './definition'

export class FlowStorageError extends Error {}

export const missingInput = '名前と取得する値を入力してください'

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
        '同じ ID のファイルがあります。ファイルを直すか、別の場所に移してください',
      )
    if (!['EROFS', 'EACCES', 'EPERM'].includes(code)) throw error
    throw new FlowStorageError('フローを置くフォルダーに書き込めません')
  }
}

const pathOf = (dir: string, id: string) => join(dir, `${id}.json`)

export const flowSource = (flow: PageFlow): string => JSON.stringify(flow, null, 2)

export async function saveFlow(dir: string, flow: PageFlow, id = newId()): Promise<string> {
  const source = flowSource(checkFlow(flow))
  await changeFiles(async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(pathOf(dir, id), source, { flag: 'wx', mode: 0o600 })
  })
  return id
}

export async function updateFlow(dir: string, id: string, flow: PageFlow) {
  const source = flowSource(checkFlow(flow))
  await changeFiles(() => replaceFile(pathOf(dir, id), source))
}

export async function deleteFlow(dir: string, id: string) {
  await changeFiles(() => rm(pathOf(dir, id)))
}
