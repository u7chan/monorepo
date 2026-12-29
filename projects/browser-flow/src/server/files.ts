import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const isNotFound = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException).code === 'ENOENT'

export async function replaceFile(path: string, data: string | Uint8Array) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(`${path}.tmp`, data, { mode: 0o600 })
  await rename(`${path}.tmp`, path)
}

export async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || isNotFound(error)) return null
    throw error
  }
}

export async function listJsonIds(dir: string): Promise<string[]> {
  try {
    const files = await readdir(dir)
    return files.filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5))
  } catch (error) {
    if (isNotFound(error)) return []
    throw error
  }
}

export const newId = () => crypto.randomUUID().slice(0, 8)

export function createQueue() {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(change: () => Promise<T>): Promise<T> => {
    const result = last.then(change)
    last = result.catch(() => {})
    return result
  }
}
