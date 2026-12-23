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

export async function loadFlows(dir: string): Promise<{ flows: Flow[]; problems: FlowProblem[] }> {
  const flows = new Map<string, Flow>()
  const problems: FlowProblem[] = []
  for (const file of await flowFiles(dir)) {
    try {
      const flow = parseFlow(await readFile(join(dir, file), 'utf8'))
      if (flows.has(flow.id))
        throw new FlowDefinitionError(`id「${flow.id}」は別のファイルで使われています`)
      flows.set(flow.id, flow)
    } catch (error) {
      if (!(error instanceof FlowDefinitionError)) throw error
      problems.push({ file, message: error.message })
    }
  }
  return { flows: [...flows.values()], problems }
}
