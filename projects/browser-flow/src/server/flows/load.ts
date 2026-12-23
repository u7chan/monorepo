import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FlowProblem, PageFlow } from '../../shared/types'
import { FlowDefinitionError, parseFlow, type Flow } from './definition'
import { toPageFlow } from './edit'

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

export type LoadedFlow = Flow & { file: string; editable: PageFlow | null }

export async function loadFlows(
  dir: string,
): Promise<{ flows: LoadedFlow[]; problems: FlowProblem[] }> {
  const flows = new Map<string, LoadedFlow>()
  const problems: FlowProblem[] = []
  for (const file of await flowFiles(dir)) {
    try {
      const source = await readSource(join(dir, file))
      const flow = parseFlow(source)
      if (flows.has(flow.id))
        throw new FlowDefinitionError(`id「${flow.id}」は別のファイルで使われています`)
      flows.set(flow.id, { ...flow, file, editable: toPageFlow(flow, source) })
    } catch (error) {
      if (!(error instanceof FlowDefinitionError)) throw error
      problems.push({ file, message: error.message })
    }
  }
  return { flows: [...flows.values()], problems }
}
