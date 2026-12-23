import { rename, writeFile } from 'node:fs/promises'

export async function replaceFile(path: string, data: string | Uint8Array) {
  await writeFile(`${path}.tmp`, data, { mode: 0o600 })
  await rename(`${path}.tmp`, path)
}
