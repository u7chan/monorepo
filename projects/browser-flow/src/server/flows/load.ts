import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FlowProblem } from '../../shared/types'
import { FlowDefinitionError, idPattern, parseFlow, type Flow } from './definition'

export async function filesIn(dir: string, pattern: RegExp): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((name) => pattern.test(name)).sort()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function readSource(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    throw new FlowDefinitionError('ファイルを読めません')
  }
}

async function loadFlow(dir: string, file: string): Promise<Flow> {
  if (!file.endsWith('.json'))
    throw new FlowDefinitionError('YAML のフローは使えません。画面で作り直してください')
  const id = file.slice(0, -5)
  if (!idPattern.test(id))
    throw new FlowDefinitionError('ファイル名は英小文字、数字、ハイフンにしてください')
  return { id, definition: parseFlow(await readSource(join(dir, file))) }
}

export async function loadFlows(dir: string): Promise<{ flows: Flow[]; problems: FlowProblem[] }> {
  const flows: Flow[] = []
  const problems: FlowProblem[] = []
  for (const file of await filesIn(dir, /\.(json|ya?ml)$/)) {
    try {
      flows.push(await loadFlow(dir, file))
    } catch (error) {
      if (!(error instanceof FlowDefinitionError)) throw error
      problems.push({ file, message: error.message })
    }
  }
  return { flows, problems }
}
