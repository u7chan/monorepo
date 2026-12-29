import { validator } from 'hono/validator'
import type { PageFlow, Values } from '../../shared/types'
import { readPageFlow } from '../flows/definition'
import { missingInput } from '../flows/edit'
import { runFlow, type RunFlowOptions } from './run-flow'

type TestRequest = { id?: string | null; flow: PageFlow }

export const validateTest = validator('json', (body: TestRequest, c) => {
  const flow = readPageFlow(body?.flow)
  if (!flow) return c.json({ error: missingInput }, 400)
  return { id: typeof body.id === 'string' ? body.id : '', flow }
})

export async function testFlow(
  flow: PageFlow,
  options: Pick<RunFlowOptions, 'credentials' | 'login' | 'stepTimeoutMs' | 'signal'>,
): Promise<{ values: Values; ms: number } | { error: string }> {
  const startedAt = performance.now()
  let step = 0
  const outcome = await runFlow(flow, {
    ...options,
    onStep(index) {
      step = index
    },
  })
  if (outcome.status === 'stopped') return { error: '中止しました' }
  if (outcome.status === 'failed')
    return { error: `手順 ${step + 1} で失敗しました: ${outcome.error}` }
  return { values: outcome.values, ms: Math.round(performance.now() - startedAt) }
}
