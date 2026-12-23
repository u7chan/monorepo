import { isDeepStrictEqual } from 'node:util'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { FlowList, PageFlow, Run } from '../shared/types'
import { createAuth } from './auth/auth'
import { explain } from './browser'
import { createDrafts, DraftConflictError, validateDraft, validateDraftVersion } from './drafts'
import { FlowDefinitionError, requiredSecrets, type Flow } from './flows/definition'
import {
  deleteFlow,
  FlowStorageError,
  saveFlow,
  updateFlow,
  validateFlowChange,
  validatePageFlow,
} from './flows/edit'
import { loadFlows } from './flows/load'
import { inspectPage, validatePage } from './pages/inspect'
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

const takesSameValues = (a: PageFlow, b: PageFlow) =>
  a.url === b.url && isDeepStrictEqual([a.actions, a.fields], [b.actions, b.fields])

export function createApi({ flowsDir, dataDir, secrets, stepTimeoutMs }: ApiOptions) {
  const auth = createAuth(dataDir)
  const records = createRecords(dataDir)
  const drafts = createDrafts(dataDir)
  const runs = createRuns(records, { secrets, stepTimeoutMs })
  const findFlow = async (id: string) =>
    (await loadFlows(flowsDir)).flows.find((flow) => flow.id === id)
  const missingSecrets = (flow: Flow) => requiredSecrets(flow).filter((name) => !secrets[name])

  return new Hono()
    .route('/auth', auth.routes)
    .use(auth.requireSession)
    .get('/flows', async (c) => {
      const { flows, problems } = await loadFlows(flowsDir)
      const saved = await drafts.list()
      const list: FlowList = {
        flows: await Promise.all(
          flows.map(async (flow) => ({
            id: flow.id,
            name: flow.name,
            description: flow.description,
            missingSecrets: missingSecrets(flow),
            editable: flow.editable,
            ...(await records.read(flow.id)),
          })),
        ),
        drafts: saved.drafts,
        problems: [...problems, ...saved.problems],
      }
      return c.json(list, 200)
    })
    .post('/pages', validatePage, async (c) => {
      try {
        const { url, actions, saved } = c.req.valid('json')
        return c.json(await inspectPage(url, stepTimeoutMs, saved, actions), 200)
      } catch (error) {
        return c.json({ error: `ページを開けませんでした: ${explain(error)}` }, 502)
      }
    })
    .post('/flows', validatePageFlow, async (c) => {
      try {
        return c.json({ id: await saveFlow(flowsDir, c.req.valid('json')) }, 201)
      } catch (error) {
        if (error instanceof FlowDefinitionError) return c.json({ error: error.message }, 400)
        if (error instanceof FlowStorageError) return c.json({ error: error.message }, 500)
        throw error
      }
    })
    .put('/flows/:id', validateFlowChange, async (c) => {
      const flow = await findFlow(c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      if (!flow.editable)
        return c.json({ error: 'このフローは画面から変更できません。YAML を直してください' }, 409)
      if (runs.current()?.flowId === flow.id)
        return c.json({ error: '実行中のフローは変更できません' }, 409)
      const { before, after } = c.req.valid('json')
      if (!isDeepStrictEqual(before, flow.editable))
        return c.json(
          {
            error:
              '編集を始めたあとに、フローが変更されました。一覧に戻って、もう一度編集してください',
          },
          409,
        )
      try {
        await updateFlow(flowsDir, flow, after)
      } catch (error) {
        if (error instanceof FlowDefinitionError) return c.json({ error: error.message }, 400)
        if (error instanceof FlowStorageError) return c.json({ error: error.message }, 500)
        throw error
      }
      if (!takesSameValues(before, after)) await records.remove(flow.id)
      return c.json({ id: flow.id }, 200)
    })
    .delete('/flows/:id', async (c) => {
      const flow = await findFlow(c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      if (runs.current()?.flowId === flow.id)
        return c.json({ error: '実行中のフローは削除できません' }, 409)
      try {
        await deleteFlow(flowsDir, flow.file)
      } catch (error) {
        if (error instanceof FlowStorageError) return c.json({ error: error.message }, 500)
        throw error
      }
      await records.remove(flow.id)
      await drafts.remove(flow.id)
      return c.json({ ok: true }, 200)
    })
    .post('/drafts', validateDraft, async (c) => {
      try {
        return c.json(await drafts.save(c.req.valid('json')), 200)
      } catch (error) {
        if (error instanceof DraftConflictError) return c.json({ error: error.message }, 409)
        throw error
      }
    })
    .delete('/drafts/:id', validateDraftVersion, async (c) => {
      try {
        await drafts.removeVersion(c.req.param('id'), c.req.valid('query').version)
        return c.json({ ok: true }, 200)
      } catch (error) {
        if (error instanceof DraftConflictError) return c.json({ error: error.message }, 409)
        throw error
      }
    })
    .post('/flows/:id/run', async (c) => {
      const flow = await findFlow(c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      const missing = missingSecrets(flow)
      if (missing.length)
        return c.json({ error: `環境変数が設定されていません: ${missing.join(', ')}` }, 409)
      if (runs.current()) return c.json({ error: '別のフローを実行中です' }, 409)
      void runs.run(flow).catch(console.error)
      return c.json({ ok: true }, 202)
    })
    .get('/flows/:id/screenshot', async (c) => {
      const flow = await findFlow(c.req.param('id'))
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
