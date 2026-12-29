import { validator } from 'hono/validator'
import type { PageFlow, Values } from '../../shared/types'
import type { Credentials } from '../credentials/credentials'
import { readPageFlow } from '../flows/definition'
import { missingInput } from '../flows/edit'
import type { LoginSession } from '../logins'
import { runFlow } from './run-flow'

type TestRequest = { id?: string | null; flow: PageFlow }

export const validateTest = validator('json', (body: TestRequest, c) => {
  const flow = readPageFlow(body?.flow)
  if (!flow) return c.json({ error: missingInput }, 400)
  return { id: typeof body.id === 'string' ? body.id : '', flow }
})

export async function testFlow(
  flow: PageFlow,
  credentials: Credentials,
  stepTimeoutMs?: number,
  login: LoginSession | null = null,
  signal?: AbortSignal,
): Promise<{ values: Values; ms: number } | { error: string }> {
  const startedAt = performance.now()
  let step = 0
  const outcome = await runFlow(flow, {
    credentials,
    login,
    stepTimeoutMs,
    signal,
    onStep(index) {
      step = index
    },
  })
  if (outcome.status === 'stopped') return { error: '中止しました' }
  if (outcome.status === 'failed')
    return { error: `手順 ${step + 1} で失敗しました: ${outcome.error}` }
  return { values: outcome.values, ms: Math.round(performance.now() - startedAt) }
}
