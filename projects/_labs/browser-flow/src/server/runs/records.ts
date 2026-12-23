import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FlowRecord } from '../../shared/types'

export function createRecords(dir: string) {
  const recordPath = (flowId: string) => join(dir, `${flowId}.json`)
  const screenshotPath = (flowId: string) => join(dir, `${flowId}.png`)

  async function replace(path: string, data: string | Uint8Array) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(`${path}.tmp`, data, { mode: 0o600 })
    await rename(`${path}.tmp`, path)
  }

  async function read(flowId: string): Promise<FlowRecord> {
    try {
      return JSON.parse(await readFile(recordPath(flowId), 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return { lastRun: null, lastSuccess: null }
    }
  }

  async function save(flowId: string, record: FlowRecord, screenshot: Uint8Array | null) {
    if (screenshot) await replace(screenshotPath(flowId), screenshot)
    else await rm(screenshotPath(flowId), { force: true })
    await replace(recordPath(flowId), JSON.stringify(record, null, 2))
  }

  async function remove(flowId: string) {
    await rm(screenshotPath(flowId), { force: true })
    await rm(recordPath(flowId), { force: true })
  }

  return { read, save, remove, screenshotPath }
}
