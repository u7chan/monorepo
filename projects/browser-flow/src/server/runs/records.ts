import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { FlowRecord } from '../../shared/types'
import { replaceFile } from '../files'

export function createRecords(dir: string) {
  const recordPath = (flowId: string) => join(dir, `${flowId}.json`)
  const shotsDir = (flowId: string) => join(dir, 'shots', flowId)
  const shotPath = (flowId: string, step: number) => join(shotsDir(flowId), `${step}.jpg`)
  const screenshotPath = (flowId: string) => join(dir, `${flowId}.png`)

  async function replace(path: string, data: string | Uint8Array) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await replaceFile(path, data)
  }

  async function read(flowId: string): Promise<FlowRecord> {
    try {
      return JSON.parse(await readFile(recordPath(flowId), 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return { lastRun: null, lastSuccess: null }
    }
  }

  const deleteShots = (flowId: string) => rm(shotsDir(flowId), { recursive: true, force: true })

  async function save(
    flowId: string,
    record: FlowRecord,
    screenshot: Uint8Array | null,
    shots: Map<number, Uint8Array>,
  ) {
    await deleteShots(flowId)
    if (shots.size) await mkdir(shotsDir(flowId), { recursive: true, mode: 0o700 })
    for (const [step, image] of shots) await replaceFile(shotPath(flowId, step), image)
    if (screenshot) await replace(screenshotPath(flowId), screenshot)
    else await rm(screenshotPath(flowId), { force: true })
    await replace(recordPath(flowId), JSON.stringify(record, null, 2))
  }

  async function removeShots(flowId: string) {
    await deleteShots(flowId)
    const record = await read(flowId)
    if (!record.lastRun?.log) return
    const log = record.lastRun.log.map(({ shot: _, ...entry }) => entry)
    const saved = { ...record, lastRun: { ...record.lastRun, log } }
    await replace(recordPath(flowId), JSON.stringify(saved, null, 2))
  }

  async function remove(flowId: string) {
    await deleteShots(flowId)
    await rm(screenshotPath(flowId), { force: true })
    await rm(recordPath(flowId), { force: true })
  }

  return { read, save, remove, removeShots, screenshotPath, shotPath }
}
