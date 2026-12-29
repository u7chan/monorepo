import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Stored = { hash: string; prefix: string; createdAt: number; lastUsedAt: number | null; enabled: boolean }
export type KeyInfo = Omit<Stored, 'hash'>
export type KeyStore = ReturnType<typeof createKeyStore>

const isStored = (value: Partial<Stored> | null): value is Stored =>
  typeof value?.hash === 'string' &&
  /^[0-9a-f]{64}$/.test(value.hash) &&
  typeof value.prefix === 'string' &&
  typeof value.createdAt === 'number' &&
  (value.lastUsedAt === null || typeof value.lastUsedAt === 'number') &&
  typeof value.enabled === 'boolean'

const digest = (token: string) => createHash('sha256').update(token).digest()

export function createKeyStore({ dataDir, now = Date.now }: { dataDir: string; now?: () => number }) {
  const path = join(dataDir, 'api-key.json')

  const read = (): Stored | null => {
    try {
      const stored = JSON.parse(readFileSync(path, 'utf8')) as Partial<Stored> | null
      if (!isStored(stored)) throw new Error('Invalid API key data')
      return stored
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) console.error('Failed to read the API key', error)
      return null
    }
  }
  const write = (stored: Stored) => {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    writeFileSync(`${path}.tmp`, JSON.stringify(stored), { mode: 0o600 })
    renameSync(`${path}.tmp`, path)
  }

  return {
    info(): KeyInfo | null {
      const stored = read()
      if (!stored) return null
      const { hash: _, ...info } = stored
      return info
    },

    issue(): string {
      const token = `ha_${randomBytes(32).toString('base64url')}`
      write({ hash: digest(token).toString('hex'), prefix: token.slice(0, 7), createdAt: now(), lastUsedAt: null, enabled: true })
      return token
    },

    setEnabled(enabled: boolean): boolean {
      const stored = read()
      if (stored) write({ ...stored, enabled })
      return stored !== null
    },

    verify(token: string): boolean {
      const stored = read()
      if (!stored?.enabled || !timingSafeEqual(digest(token), Buffer.from(stored.hash, 'hex'))) return false
      try {
        write({ ...stored, lastUsedAt: now() })
      } catch (error) {
        console.error('Failed to record the API key usage', error)
      }
      return true
    },
  }
}
