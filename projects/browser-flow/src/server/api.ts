import { isDeepStrictEqual } from 'node:util'
import { Hono } from 'hono'
import { stream, streamSSE } from 'hono/streaming'
import { operationsOf } from '../shared/login'
import type { FlowList, PageEvent, PageFlow, Run } from '../shared/types'
import { createAuth } from './auth/auth'
import { explain } from './browser'
import { validateCredential, validateCredentialKey } from './credentials/credentials'
import { CredentialError } from './credentials/secret-key'
import {
  DraftConflictError,
  validateDraft,
  validateDraftSource,
  validateDraftVersion,
} from './drafts'
import {
  checkFlow,
  FlowDefinitionError,
  idPattern,
  originOf,
  parseFlow,
  requiredCredentials,
} from './flows/definition'
import {
  deleteFlow,
  flowSource,
  FlowStorageError,
  saveFlow,
  updateFlow,
  validateFlowChange,
  validatePageFlow,
} from './flows/edit'
import { attachmentHeader, previewFlow, validateSource } from './flows/exchange'
import { validateOrder } from './flows/order'
import { validatePermission } from './mcp/permissions'
import { TokenConflictError, validateIssue } from './mcp/token'
import { inspectPage, validatePage } from './pages/inspect'
import { testFlow, validateTest } from './runs/test-run'
import { RunRefusedError, type Service } from './service'

const keepAliveMs = 5000

const takesSameValues = (a: PageFlow, b: PageFlow) =>
  a.url === b.url &&
  isDeepStrictEqual(
    [operationsOf(a.actions), a.fields, a.group],
    [operationsOf(b.actions), b.fields, b.group],
  )

export function createApi(service: Service) {
  const { flowsDir, dataDir, stepTimeoutMs } = service
  const { records, drafts, order, credentials, permissions, mcpToken, runs } = service
  const { listFlows, findFlow, logins } = service
  const auth = createAuth(dataDir)
  // 失敗を伝えない: フローは追加できていて、もう一度追加すると二重になる
  const putLast = (added: string) =>
    order
      .change(async () => {
        const ids = (await listFlows()).flows.map(({ id }) => id)
        return [...ids.filter((id) => id !== added), added]
      })
      .catch(console.error)

  const hasOwner = async (id: string) =>
    !!(await findFlow(id)) || (await drafts.list()).drafts.some((draft) => draft.id === id)

  return new Hono()
    .route('/auth', auth.routes)
    .use(auth.requireSession)
    .get('/flows', async (c) => {
      const {
        flows,
        problems,
        credentials: registered,
        secretKeyProblem,
      } = await service.summarizeFlows()
      const saved = await drafts.list()
      const list: FlowList = {
        flows,
        drafts: saved.drafts,
        problems: [...problems, ...saved.problems],
        credentials: registered,
        secretKeyProblem,
        mcpTokenIssuedAt: await mcpToken.issuedAt(),
      }
      return c.json(list, 200)
    })
    .put('/flow-order', validateOrder, async (c) => {
      await order.change(async () => c.req.valid('json').ids)
      return c.json({ ok: true }, 200)
    })
    .post('/pages', validatePage, async (c) => {
      try {
        const { id, fresh, url, actions, saved, lists } = c.req.valid('json')
        const { origin } = new URL(url)
        const values = await credentials.read(id ?? '', origin, requiredCredentials(actions))
        const owner = id ?? ''
        const login = logins.open({ owner, url, actions, credentials: values, fresh })
        c.header('Content-Type', 'application/x-ndjson')
        return stream(c, async (output) => {
          const stopping = new AbortController()
          output.onAbort(() => stopping.abort())
          const send = (event: PageEvent) => output.writeln(JSON.stringify(event))
          try {
            const { shots: _, ...view } = await inspectPage(
              url,
              stepTimeoutMs,
              saved,
              actions,
              values,
              lists,
              {
                login,
                signal: stopping.signal,
                onResume: (resumed) => void send({ resumed }),
                onShot: (shot) => void send({ shot }),
              },
            )
            await send({ view })
          } catch (error) {
            await send({ error: `ページを開けませんでした: ${explain(error)}` })
          }
        })
      } catch (error) {
        if (error instanceof CredentialError) return c.json({ error: error.message }, 409)
        throw error
      }
    })
    .post('/test-runs', validateTest, async (c) => {
      const { id, flow: pageFlow } = c.req.valid('json')
      try {
        const flow = checkFlow(pageFlow)
        const names = requiredCredentials(flow.actions)
        const values = await credentials.read(id, originOf(flow), names)
        const missing = names.filter((name) => !values.has(name))
        if (missing.length)
          return c.json({ error: `シークレットが登録されていません: ${missing.join(', ')}` }, 409)
        const { url, actions } = flow
        const login = logins.open({ owner: id, url, actions, credentials: values })
        const result = await testFlow(flow, values, stepTimeoutMs, login, c.req.raw.signal)
        return 'error' in result ? c.json(result, 502) : c.json(result, 200)
      } catch (error) {
        if (error instanceof FlowDefinitionError) return c.json({ error: error.message }, 400)
        if (error instanceof CredentialError) return c.json({ error: error.message }, 409)
        throw error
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
          await credentials.keepOrigin(id, originOf(flow)).catch(console.error)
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
      if (runs.current()?.flowId === flow.id)
        return c.json({ error: '実行中のフローは変更できません' }, 409)
      const { before, after } = c.req.valid('json')
      if (!isDeepStrictEqual(before, flow.definition))
        return c.json(
          {
            error:
              '編集を始めたあとに、フローが変更されました。一覧に戻って、もう一度編集してください',
          },
          409,
        )
      try {
        await updateFlow(flowsDir, flow.id, after)
      } catch (error) {
        if (error instanceof FlowDefinitionError) return c.json({ error: error.message }, 400)
        if (error instanceof FlowStorageError) return c.json({ error: error.message }, 500)
        throw error
      }
      if (!takesSameValues(before, after)) await records.remove(flow.id)
      else if (!after.screenshots) await records.removeShots(flow.id)
      const origin = originOf(after)
      if (origin !== originOf(before)) await credentials.keepOrigin(flow.id, origin)
      return c.json({ id: flow.id }, 200)
    })
    .delete('/flows/:id', async (c) => {
      const flow = await findFlow(c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      if (runs.current()?.flowId === flow.id)
        return c.json({ error: '実行中のフローは削除できません' }, 409)
      try {
        await deleteFlow(flowsDir, flow.id)
      } catch (error) {
        if (error instanceof FlowStorageError) return c.json({ error: error.message }, 500)
        throw error
      }
      await records.remove(flow.id)
      await drafts.remove(flow.id)
      await credentials.remove(flow.id)
      logins.forget(flow.id)
      await permissions.set(flow.id, false)
      return c.json({ ok: true }, 200)
    })
    .get('/flows/:id/export', async (c) => {
      const flow = await findFlow(c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      return new Response(flowSource(flow.definition), {
        headers: {
          'Content-Type': 'application/json',
          'Content-Disposition': attachmentHeader(flow.definition.name),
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
        const id = await saveFlow(flowsDir, parseFlow(c.req.valid('json').source))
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
        if (idPattern.test(id) && !(await hasOwner(id))) {
          await credentials.remove(id)
          logins.forget(id)
        }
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
        logins.forget(id)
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
        logins.forget(id)
        return c.json({ ok: true }, 200)
      } catch (error) {
        if (error instanceof CredentialError) return c.json({ error: error.message }, 409)
        throw error
      }
    })
    .post('/flows/:id/run', async (c) => {
      const flow = await findFlow(c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      try {
        await service.startRun(flow, { reusesLogin: true })
        return c.json({ ok: true }, 202)
      } catch (error) {
        if (error instanceof RunRefusedError || error instanceof CredentialError)
          return c.json({ error: error.message }, 409)
        throw error
      }
    })
    .delete('/runs/:id', (c) =>
      runs.stop(c.req.param('id'))
        ? c.json({ ok: true }, 202)
        : c.json({ error: 'この実行は、もう終わっています' }, 404),
    )
    .delete('/flows/:id/login', async (c) => {
      const flow = await findFlow(c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      logins.forget(flow.id)
      return c.json({ ok: true }, 200)
    })
    .put('/flows/:id/agent', validatePermission, async (c) => {
      const flow = await findFlow(c.req.param('id'))
      if (!flow) return c.json({ error: 'フローが見つかりません' }, 404)
      await permissions.set(flow.id, c.req.valid('json').allowed)
      return c.json({ ok: true }, 200)
    })
    .post('/mcp-token', validateIssue, async (c) => {
      try {
        return c.json(await mcpToken.issue(c.req.valid('json').issuedAt), 201)
      } catch (error) {
        if (error instanceof TokenConflictError) return c.json({ error: error.message }, 409)
        throw error
      }
    })
    .delete('/mcp-token', async (c) => {
      await mcpToken.revoke()
      return c.json({ ok: true }, 200)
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
