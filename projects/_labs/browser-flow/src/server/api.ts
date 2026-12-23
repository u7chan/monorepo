import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { FlowList, Run } from '../shared/types'
import { createAuth } from './auth/auth'
import { requiredSecrets, type Flow } from './flows/definition'
import { loadFlows } from './flows/load'
import { createRecords } from './runs/records'
import { createRuns } from './runs/runs'
import type { Secrets } from './runs/secrets'

export type ApiOptions = {
  flowsDir: string
  dataDir: string
  secrets: Secrets
  stepTimeoutMs?: number
}

const keepAliveMs = 5000

export function createApi({ flowsDir, dataDir, secrets, stepTimeoutMs }: ApiOptions) {
  const auth = createAuth(dataDir)
  const records = createRecords(dataDir)
  const runs = createRuns(records, { secrets, stepTimeoutMs })
  const missingSecrets = (flow: Flow) => requiredSecrets(flow).filter((name) => !secrets[name])

  return new Hono()
    .route('/auth', auth.routes)
    .use(auth.requireSession)
    .get('/flows', async (c) => {
      const { flows, problems } = await loadFlows(flowsDir)
      const list: FlowList = {
        flows: await Promise.all(
          flows.map(async (flow) => ({
            id: flow.id,
            name: flow.name,
            description: flow.description,
            missingSecrets: missingSecrets(flow),
            ...(await records.read(flow.id)),
          })),
        ),
        problems,
      }
      return c.json(list, 200)
    })
    .post('/flows/:id/run', async (c) => {
      const { flows } = await loadFlows(flowsDir)
      const flow = flows.find(({ id }) => id === c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      const missing = missingSecrets(flow)
      if (missing.length)
        return c.json({ error: `環境変数が設定されていません: ${missing.join(', ')}` }, 409)
      if (runs.current()) return c.json({ error: '別のフローを実行中です' }, 409)
      void runs.run(flow).catch(console.error)
      return c.json({ ok: true }, 202)
    })
    .get('/flows/:id/screenshot', async (c) => {
      const { flows } = await loadFlows(flowsDir)
      const flow = flows.find(({ id }) => id === c.req.param('id'))
      const file = flow && Bun.file(records.screenshotPath(flow.id))
      if (!file || !(await file.exists())) return c.notFound()
      return new Response(file, { headers: { 'Cache-Control': 'no-store' } })
    })
    .get('/events', (c) =>
      streamSSE(c, async (stream) => {
        const send = (run: Run | null) => stream.writeSSE({ data: JSON.stringify(run) })
        const unsubscribe = runs.subscribe(send)
        stream.onAbort(unsubscribe)
        await send(runs.current())
        while (!stream.aborted) {
          await stream.sleep(keepAliveMs)
          await stream.writeSSE({ event: 'keep-alive', data: '' })
        }
      }),
    )
}

export type Api = ReturnType<typeof createApi>
