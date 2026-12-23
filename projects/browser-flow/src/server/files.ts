import { rename, writeFile } from 'node:fs/promises'

export async function replaceFile(path: string, data: string | Uint8Array) {
  await writeFile(`${path}.tmp`, data, { mode: 0o600 })
  await rename(`${path}.tmp`, path)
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
