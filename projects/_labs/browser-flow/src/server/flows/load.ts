import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FlowProblem } from '../../shared/types'
import { FlowDefinitionError, parseFlow, type Flow } from './definition'

async function flowFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((name) => /\.ya?ml$/.test(name)).sort()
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

export type LoadedFlow = Flow & { file: string }

export async function loadFlows(
  dir: string,
): Promise<{ flows: LoadedFlow[]; problems: FlowProblem[] }> {
  const flows = new Map<string, LoadedFlow>()
  const problems: FlowProblem[] = []
  for (const file of await flowFiles(dir)) {
    try {
      const flow = parseFlow(await readSource(join(dir, file)))
      if (flows.has(flow.id))
        throw new FlowDefinitionError(`id「${flow.id}」は別のファイルで使われています`)
      flows.set(flow.id, { ...flow, file })
    } catch (error) {
      if (!(error instanceof FlowDefinitionError)) throw error
      problems.push({ file, message: error.message })
    }
  }
  return { flows: [...flows.values()], problems }
}
