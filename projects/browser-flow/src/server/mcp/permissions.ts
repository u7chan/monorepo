import { join } from 'node:path'
import { validator } from 'hono/validator'
import { createQueue, readJson, replaceFile } from '../files'

export const validatePermission = validator('json', (body: { allowed: boolean }, c) =>
  typeof body?.allowed === 'boolean'
    ? { allowed: body.allowed }
    : c.json({ error: '許可の指定が正しくありません' }, 400),
)

export function createPermissions(dataDir: string) {
  // フローのファイルに書かない: 取り込んだフローが、人の確認なしに許可済みになる
  const path = join(dataDir, '.agent-flows.json')
  const inOrder = createQueue()

  async function read(): Promise<Set<string>> {
    const ids = await readJson(path)
    return new Set(Array.isArray(ids) ? ids : [])
  }

  const set = (id: string, allowed: boolean) =>
    inOrder(async () => {
      const ids = await read()
      if (ids.has(id) === allowed) return
      if (allowed) ids.add(id)
      else ids.delete(id)
      await replaceFile(path, JSON.stringify([...ids]))
    })

  return { read, set }
}
