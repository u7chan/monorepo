import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { validator } from 'hono/validator'
import type { CredentialKey, FlowProblem } from '../../shared/types'
import { createQueue, replaceFile } from '../files'
import { credentialPattern, idPattern } from '../flows/definition'
import type { Cipher } from './cipher'
import { CredentialError, type SecretKey } from './secret-key'

export type Credentials = ReadonlyMap<string, string>

type Entry = { origin: string; name: string; value: string }

const isText = (value: unknown): value is string => typeof value === 'string' && !!value.trim()

const isOrigin = (value: unknown): value is string =>
  isText(value) && /^https?:/.test(value) && URL.parse(value)?.origin === value

const isKey = (origin: unknown, name: unknown) =>
  isOrigin(origin) && isText(name) && credentialPattern.test(name)

export const validateCredential = validator('json', (body: Entry, c) => {
  const { origin, name, value } = body ?? {}
  return isKey(origin, name) && isText(value)
    ? { origin, name, value }
    : c.json({ error: 'Key（40 文字まで）と Value を入力してください' }, 400)
})

export const validateCredentialKey = validator('query', ({ origin, name }, c) =>
  isKey(origin, name)
    ? { origin: origin as string, name: name as string }
    : c.json({ error: '削除するシークレットの指定が正しくありません' }, 400),
)

function parseEntries(source: string): Entry[] | null {
  try {
    const entries = JSON.parse(source) as Entry[]
    const isValid =
      Array.isArray(entries) &&
      entries.every((entry) => isKey(entry?.origin, entry?.name) && isText(entry.value))
    return isValid ? entries : null
  } catch {
    return null
  }
}

export function createCredentials(dataDir: string, secretKey: SecretKey) {
  const dir = join(dataDir, 'credentials')
  const pathOf = (owner: string) => join(dir, `${owner}.json`)
  const inOrder = createQueue()

  async function listOwners(): Promise<string[]> {
    const files = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    return files.filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5))
  }

  async function openCipher(): Promise<Cipher | null> {
    const cipher = await secretKey.read()
    if (!cipher && (await listOwners()).length)
      throw new CredentialError(
        '暗号鍵が見つかりません。元の鍵に戻してください。戻せないときは、登録済みのシークレットをすべて削除して、登録し直してください',
      )
    return cipher
  }

  async function keyProblem(): Promise<string | null> {
    try {
      await openCipher()
      return null
    } catch (error) {
      if (error instanceof CredentialError) return error.message
      throw error
    }
  }

  // 値だけを暗号化して済ませない: 別のサイトやフローの行に移しても、復号できてしまう
  const placeOf = (owner: string, { origin, name }: CredentialKey) =>
    JSON.stringify([owner, origin, name])

  async function load(owner: string): Promise<Entry[]> {
    let source: string
    try {
      source = await readFile(pathOf(owner), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const entries = parseEntries(source)
    if (!entries) throw new CredentialError('シークレットのファイルを読めません')
    return entries
  }

  async function store(owner: string, entries: Entry[]) {
    if (!entries.length) return rm(pathOf(owner), { force: true })
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await replaceFile(pathOf(owner), JSON.stringify(entries, null, 2))
  }

  function decrypt(cipher: Cipher, owner: string, entry: Entry): string {
    try {
      return cipher.decrypt(entry.value, placeOf(owner, entry))
    } catch {
      throw new CredentialError(
        `シークレット「${entry.name}」を復号できません。暗号鍵を元に戻すか、値を上書きしてください`,
      )
    }
  }

  async function list(): Promise<{
    credentials: (CredentialKey & { owner: string })[]
    problems: FlowProblem[]
  }> {
    const owners = await listOwners()
    const problems: FlowProblem[] = []
    const credentials = await Promise.all(
      owners.sort().map(async (owner) => {
        try {
          return (await load(owner)).map(({ origin, name }) => ({ owner, origin, name }))
        } catch {
          problems.push({
            file: `credentials/${owner}.json`,
            message: 'シークレットを読めません',
          })
          return []
        }
      }),
    )
    return { credentials: credentials.flat(), problems }
  }

  async function read(owner: string, origin: string, names: string[]): Promise<Credentials> {
    if (!names.length || !idPattern.test(owner)) return new Map()
    const entries = (await load(owner)).filter(
      (entry) => entry.origin === origin && names.includes(entry.name),
    )
    const cipher = await openCipher()
    if (!cipher) return new Map()
    return new Map(entries.map((entry) => [entry.name, decrypt(cipher, owner, entry)]))
  }

  const isSameKey = (a: CredentialKey, b: CredentialKey) =>
    a.origin === b.origin && a.name === b.name

  const save = (owner: string, { origin, name, value }: Entry) =>
    inOrder(async () => {
      const cipher = (await openCipher()) ?? (await secretKey.create())
      const key = { origin, name }
      const entry = { ...key, value: cipher.encrypt(value, placeOf(owner, key)) }
      const entries = await load(owner)
      const index = entries.findIndex((item) => isSameKey(item, key))
      await store(owner, index < 0 ? [...entries, entry] : entries.with(index, entry))
    })

  const removeKey = (owner: string, key: CredentialKey) =>
    inOrder(async () =>
      store(
        owner,
        (await load(owner)).filter((entry) => !isSameKey(entry, key)),
      ),
    )

  const keepOrigin = (owner: string, origin: string) =>
    inOrder(async () => {
      const entries = await load(owner)
      const kept = entries.filter((entry) => entry.origin === origin)
      if (kept.length < entries.length) await store(owner, kept)
    })

  const remove = (owner: string) => inOrder(() => rm(pathOf(owner), { force: true }))

  return { keyProblem, list, read, save, removeKey, keepOrigin, remove }
}
