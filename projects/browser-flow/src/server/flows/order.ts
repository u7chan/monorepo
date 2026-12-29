import { join } from 'node:path'
import { validator } from 'hono/validator'
import { createQueue, readJson, replaceFile } from '../files'
import { idPattern } from './definition'

const isIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string' && idPattern.test(id))

export const validateOrder = validator('json', (body: { ids: string[] }, c) =>
  isIds(body?.ids) ? { ids: body.ids } : c.json({ error: '並び順が正しくありません' }, 400),
)

export function createOrder(dataDir: string) {
  // order.json にしない: ID が order のフローの実行結果と、同じファイルになる
  const path = join(dataDir, '.order.json')
  const inOrder = createQueue()

  async function read(): Promise<string[]> {
    const ids = await readJson(path)
    return isIds(ids) ? ids : []
  }

  const change = (makeIds: () => Promise<string[]>) =>
    inOrder(async () => replaceFile(path, JSON.stringify(await makeIds())))

  return { read, change }
}
