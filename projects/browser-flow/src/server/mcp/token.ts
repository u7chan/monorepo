import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createQueue, replaceFile } from '../files'

type SavedToken = { hash: string; issuedAt: string }

const digest = (token: string) => createHash('sha256').update(token).digest()

export function createMcpToken(dataDir: string) {
  // mcp-token.json にしない: ID が mcp-token のフローの実行結果と、同じファイルになる
  const path = join(dataDir, '.mcp-token.json')
  const inOrder = createQueue()

  async function read(): Promise<SavedToken | null> {
    try {
      const saved = JSON.parse(await readFile(path, 'utf8')) as SavedToken | null
      return /^[a-f0-9]{64}$/.test(saved?.hash ?? '') ? saved : null
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT')
        return null
      throw error
    }
  }

  const issue = () =>
    inOrder(async () => {
      const token = randomBytes(32).toString('base64url')
      const saved: SavedToken = {
        hash: digest(token).toString('hex'),
        issuedAt: new Date().toISOString(),
      }
      await mkdir(dataDir, { recursive: true, mode: 0o700 })
      await replaceFile(path, JSON.stringify(saved))
      return token
    })

  const revoke = () => inOrder(() => rm(path, { force: true }))

  async function verify(token: string): Promise<boolean> {
    const saved = await read()
    return saved !== null && timingSafeEqual(digest(token), Buffer.from(saved.hash, 'hex'))
  }

  const issuedAt = async () => (await read())?.issuedAt ?? null

  return { issue, revoke, verify, issuedAt }
}
