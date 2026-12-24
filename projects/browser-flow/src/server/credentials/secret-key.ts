import { randomBytes } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceFile } from '../files'
import { createCipher, type Cipher } from './cipher'

export class CredentialError extends Error {}

export type SecretKey = ReturnType<typeof createSecretKey>

export function createSecretKey(keysDir: string, fixedKey?: string) {
  const path = join(keysDir, 'secret-key')
  const fixed = fixedKey ? createCipher(fixedKey) : null

  async function read(): Promise<Cipher | null> {
    if (fixed) return fixed
    try {
      return createCipher((await readFile(path, 'utf8')).trim())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      // 作り直さない: 登録済みのシークレットを、二度と復号できなくなる
      throw new CredentialError(
        '暗号鍵のファイル（secret-key）を読めません。元の鍵に戻してください。戻せないときは、このファイルを削除してください',
      )
    }
  }

  async function create(): Promise<Cipher> {
    const key = randomBytes(32).toString('hex')
    try {
      await mkdir(keysDir, { recursive: true, mode: 0o700 })
      await replaceFile(path, `${key}\n`)
    } catch (error) {
      console.error(error)
      throw new CredentialError(
        '暗号鍵を保存できません。サーバーの BROWSER_FLOW_KEYS_DIR に書き込めるか確かめてください',
      )
    }
    return createCipher(key)
  }

  return { read, create }
}
