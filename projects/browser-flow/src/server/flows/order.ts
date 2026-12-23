import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validator } from 'hono/validator'
import { createQueue, replaceFile } from '../files'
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
    try {
      const ids: unknown = JSON.parse(await readFile(path, 'utf8'))
      return isIds(ids) ? ids : []
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT')
        return []
      throw error
    }
  }

  const change = (makeIds: () => Promise<string[]>) =>
    inOrder(async () => {
      const ids = await makeIds()
      await mkdir(dataDir, { recursive: true, mode: 0o700 })
      await replaceFile(path, JSON.stringify(ids))
    })

  return { read, change }
}
