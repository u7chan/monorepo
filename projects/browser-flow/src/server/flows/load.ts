import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FlowProblem } from '../../shared/types'
import { listJsonIds } from '../files'
import { FlowDefinitionError, idPattern, parseFlow, type Flow } from './definition'

async function readSource(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    throw new FlowDefinitionError('ファイルを読めません')
  }
}

async function loadFlow(dir: string, id: string, file: string): Promise<Flow> {
  if (!idPattern.test(id))
    throw new FlowDefinitionError('ファイル名は英小文字、数字、ハイフンにしてください')
  return { id, definition: parseFlow(await readSource(join(dir, file))) }
}

export async function loadFlows(dir: string): Promise<{ flows: Flow[]; problems: FlowProblem[] }> {
  const flows: Flow[] = []
  const problems: FlowProblem[] = []
  const files = (await listJsonIds(dir)).map((id) => ({ id, file: `${id}.json` }))
  // ID の順にしない: 記号を含む ID で、これまでの並び順が変わる
  files.sort((a, b) => (a.file < b.file ? -1 : 1))
  for (const { id, file } of files) {
    try {
      flows.push(await loadFlow(dir, id, file))
    } catch (error) {
      if (!(error instanceof FlowDefinitionError)) throw error
      problems.push({ file, message: error.message })
    }
  }
  return { flows, problems }
}
