import { randomBytes } from 'node:crypto'
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isNotFound } from '../files'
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
      if (isNotFound(error)) return null
      // 作り直さない: 登録済みのシークレットを、二度と復号できなくなる
      throw new CredentialError(
        '暗号鍵のファイル（secret-key）を読めません。元の鍵に戻してください。戻せないときは、このファイルを削除してください',
      )
    }
  }

  async function create(): Promise<Cipher> {
    const temporaryPath = `${path}.${crypto.randomUUID()}.tmp`
    try {
      await mkdir(keysDir, { recursive: true, mode: 0o700 })
      await writeFile(temporaryPath, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })
      // rename にしない: 別のプロセスが先に作った鍵を置き換え、その鍵で保存した値を失う
      await link(temporaryPath, path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
    } catch (error) {
      console.error(error)
      throw new CredentialError(
        '暗号鍵を保存できません。サーバーの BROWSER_FLOW_KEYS_DIR に書き込めるか確かめてください',
      )
    } finally {
      await rm(temporaryPath, { force: true }).catch(console.error)
    }
    const cipher = await read()
    if (!cipher) throw new CredentialError('暗号鍵を読めません。もう一度登録してください')
    return cipher
  }

  return { read, create }
}
