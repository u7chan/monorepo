import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { arrange } from '../shared/flow-order'
import type { FlowList, PageFlow, Run } from '../shared/types'
import { createAuth } from './auth/auth'
import { explain } from './browser'
import {
  createCredentials,
  CredentialError,
  validateCredential,
  validateCredentialKey,
} from './credentials/credentials'
import {
  createDrafts,
  DraftConflictError,
  validateDraft,
  validateDraftSource,
  validateDraftVersion,
} from './drafts'
import {
  FlowDefinitionError,
  idPattern,
  requiredCredentials,
  requiredSecrets,
  type Flow,
} from './flows/definition'
import {
  deleteFlow,
  FlowStorageError,
  saveFlow,
  updateFlow,
  validateFlowChange,
  validatePageFlow,
} from './flows/edit'
import { attachmentHeader, importFlow, previewFlow, validateSource } from './flows/exchange'
import { loadFlows } from './flows/load'
import { createOrder, validateOrder } from './flows/order'
import { inspectPage, usedCredentials, validatePage } from './pages/inspect'
import { createRecords } from './runs/records'
import { createRuns } from './runs/runs'
import type { Secrets } from './runs/secrets'

export type ApiOptions = {
  flowsDir: string
  dataDir: string
  secrets: Secrets
  secretKey?: string
  stepTimeoutMs?: number
}

const keepAliveMs = 5000

const takesSameValues = (a: PageFlow, b: PageFlow) =>
  a.url === b.url && isDeepStrictEqual([a.actions, a.fields], [b.actions, b.fields])

export function createApi({ flowsDir, dataDir, secrets, secretKey, stepTimeoutMs }: ApiOptions) {
  const auth = createAuth(dataDir)
  const records = createRecords(dataDir)
  const drafts = createDrafts(dataDir)
  const order = createOrder(dataDir)
  const credentials = createCredentials(dataDir, secretKey)
  const runs = createRuns(records, { secrets, stepTimeoutMs })
  const listFlows = async () => {
    const { flows, problems } = await loadFlows(flowsDir)
    return { flows: arrange(flows, await order.read()), problems }
  }
  // 失敗を伝えない: フローは追加できていて、もう一度追加すると二重になる
  const putLast = (added: string) =>
    order
      .change(async () => {
        const ids = (await listFlows()).flows.map(({ id }) => id)
        return [...ids.filter((id) => id !== added), added]
      })
      .catch(console.error)
  const findFlow = async (id: string) =>
    (await loadFlows(flowsDir)).flows.find((flow) => flow.id === id)
  const missingSecrets = (flow: Flow) => requiredSecrets(flow).filter((name) => !secrets[name])

  const hasOwner = async (id: string) =>
    !!(await findFlow(id)) || (await drafts.list()).drafts.some((draft) => draft.id === id)

  return new Hono()
    .route('/auth', auth.routes)
    .use(auth.requireSession)
    .get('/flows', async (c) => {
      const { flows, problems } = await listFlows()
      const saved = await drafts.list()
      const registered = await credentials.list()
      const missingCredentials = (flow: Flow) =>
        requiredCredentials(flow).filter(
          (name) =>
            !registered.credentials.some(
              (item) =>
                item.owner === flow.id && item.origin === flow.baseUrl && item.name === name,
            ),
        )
      const list: FlowList = {
        flows: await Promise.all(
          flows.map(async (flow) => ({
            id: flow.id,
            name: flow.name,
            description: flow.description,
            missingSecrets: missingSecrets(flow),
            origin: flow.baseUrl,
            credentials: requiredCredentials(flow),
            missingCredentials: missingCredentials(flow),
            editable: flow.editable,
            ...(await records.read(flow.id)),
          })),
        ),
        drafts: saved.drafts,
        problems: [...problems, ...saved.problems, ...registered.problems],
        credentials: registered.credentials,
        canSaveCredentials: credentials.isReady,
      }
      return c.json(list, 200)
    })
    .put('/flow-order', validateOrder, async (c) => {
      await order.change(async () => c.req.valid('json').ids)
      return c.json({ ok: true }, 200)
    })
    .post('/pages', validatePage, async (c) => {
      try {
        const { id, url, actions, saved } = c.req.valid('json')
        const { origin } = new URL(url)
        const values = await credentials.read(id ?? '', origin, usedCredentials(actions))
        return c.json(await inspectPage(url, stepTimeoutMs, saved, actions, values), 200)
      } catch (error) {
        if (error instanceof CredentialError) return c.json({ error: error.message }, 409)
        return c.json({ error: `ページを開けませんでした: ${explain(error)}` }, 502)
      }
    })
    .post('/flows', validateDraftSource, validatePageFlow, async (c) => {
      const flow = c.req.valid('json')
      const { draft } = c.req.valid('query')
      const isDraft = (await drafts.list()).drafts.some(({ id }) => id === draft)
      const inherited = draft && isDraft && !(await findFlow(draft)) ? draft : undefined
      try {
        const id = await saveFlow(flowsDir, flow, inherited)
        await putLast(id)
        if (inherited) {
          await records.remove(id)
          // 失敗を伝えない: フローは保存できていて、読めないシークレットは一覧で知らせる
          await credentials.keepOrigin(id, new URL(flow.url).origin).catch(console.error)
        }
        return c.json({ id }, 201)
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
      else if (!after.screenshots) await records.removeShots(flow.id)
      const { origin } = new URL(after.url)
      if (origin !== flow.baseUrl) await credentials.keepOrigin(flow.id, origin)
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
      await credentials.remove(flow.id)
      return c.json({ ok: true }, 200)
    })
    .get('/flows/:id/export', async (c) => {
      const flow = await findFlow(c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      return new Response(Bun.file(join(flowsDir, flow.file)), {
        headers: {
          'Content-Type': 'application/yaml; charset=utf-8',
          'Content-Disposition': attachmentHeader(flow.name),
          'Cache-Control': 'no-store',
        },
      })
    })
    .post('/imports/check', validateSource, (c) => {
      try {
        return c.json(previewFlow(c.req.valid('json').source), 200)
      } catch (error) {
        if (error instanceof FlowDefinitionError) return c.json({ error: error.message }, 400)
        throw error
      }
    })
    .post('/imports', validateSource, async (c) => {
      try {
        const id = await importFlow(flowsDir, c.req.valid('json').source)
        await putLast(id)
        return c.json({ id }, 201)
      } catch (error) {
        if (error instanceof FlowDefinitionError) return c.json({ error: error.message }, 400)
        if (error instanceof FlowStorageError) return c.json({ error: error.message }, 500)
        throw error
      }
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
        const id = c.req.param('id')
        await drafts.removeVersion(id, c.req.valid('query').version)
        if (idPattern.test(id) && !(await hasOwner(id))) await credentials.remove(id)
        return c.json({ ok: true }, 200)
      } catch (error) {
        if (error instanceof DraftConflictError) return c.json({ error: error.message }, 409)
        throw error
      }
    })
    .put('/credentials/:id', validateCredential, async (c) => {
      const id = c.req.param('id')
      if (!(await hasOwner(id))) return c.json({ error: 'フローが見つかりません' }, 404)
      try {
        await credentials.save(id, c.req.valid('json'))
        return c.json({ ok: true }, 200)
      } catch (error) {
        if (error instanceof CredentialError) return c.json({ error: error.message }, 409)
        throw error
      }
    })
    .delete('/credentials/:id', validateCredentialKey, async (c) => {
      const id = c.req.param('id')
      if (!(await hasOwner(id))) return c.json({ error: 'フローが見つかりません' }, 404)
      try {
        await credentials.removeKey(id, c.req.valid('query'))
        return c.json({ ok: true }, 200)
      } catch (error) {
        if (error instanceof CredentialError) return c.json({ error: error.message }, 409)
        throw error
      }
    })
    .post('/flows/:id/run', async (c) => {
      const flow = await findFlow(c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      const missing = missingSecrets(flow)
      if (missing.length)
        return c.json({ error: `環境変数が設定されていません: ${missing.join(', ')}` }, 409)
      try {
        const names = requiredCredentials(flow)
        const values = await credentials.read(flow.id, flow.baseUrl, names)
        const unregistered = names.filter((name) => !values.has(name))
        if (unregistered.length)
          return c.json(
            { error: `シークレットが登録されていません: ${unregistered.join(', ')}` },
            409,
          )
        if (runs.current()) return c.json({ error: '別のフローを実行中です' }, 409)
        void runs.run(flow, values).catch(console.error)
        return c.json({ ok: true }, 202)
      } catch (error) {
        if (error instanceof CredentialError) return c.json({ error: error.message }, 409)
        throw error
      }
    })
    .get('/flows/:id/screenshot', async (c) => {
      const flow = await findFlow(c.req.param('id'))
      const file = flow && Bun.file(records.screenshotPath(flow.id))
      if (!file || !(await file.exists())) return c.notFound()
      return new Response(file, { headers: { 'Cache-Control': 'no-store' } })
    })
    .get('/flows/:id/shots/:step{[0-9]+}', async (c) => {
      const flow = await findFlow(c.req.param('id'))
      const file = flow && Bun.file(records.shotPath(flow.id, Number(c.req.param('step'))))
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
