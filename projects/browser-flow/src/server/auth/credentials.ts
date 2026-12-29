import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isNotFound } from '../files'

type Credentials = { pinHash: string; secret: string }

// フローの id には使えない名前にする: 結果の <id>.json と同じフォルダーに置く
const credentialsPath = (dataDir: string) => join(dataDir, '.auth.json')

export function loadCredentials(dataDir: string): Credentials | null {
  let source: string
  try {
    source = readFileSync(credentialsPath(dataDir), 'utf8')
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
  const data = JSON.parse(source)
  if (typeof data?.pinHash !== 'string' || !/^[a-f0-9]{64}$/.test(data.secret))
    throw new Error(`Invalid credentials in ${credentialsPath(dataDir)}`)
  return data
}

export function registerPin(dataDir: string, pin: string): Credentials | null {
  const credentials = {
    pinHash: Bun.password.hashSync(pin),
    secret: randomBytes(32).toString('hex'),
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  try {
    writeFileSync(credentialsPath(dataDir), JSON.stringify(credentials), {
      flag: 'wx',
      mode: 0o600,
    })
    return credentials
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null
    throw error
  }
}

export function clearPin(dataDir: string) {
  rmSync(credentialsPath(dataDir), { force: true })
}
