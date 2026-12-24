import { arrange } from '../shared/flow-order'
import type { FlowSummary } from '../shared/types'
import { createCredentials } from './credentials/credentials'
import { createSecretKey } from './credentials/secret-key'
import { createDrafts } from './drafts'
import { originOf, requiredCredentials, type Flow } from './flows/definition'
import { loadFlows } from './flows/load'
import { createOrder } from './flows/order'
import { createPermissions } from './mcp/permissions'
import { createMcpToken } from './mcp/token'
import { createRecords } from './runs/records'
import { createRuns } from './runs/runs'

export type ServiceOptions = {
  flowsDir: string
  dataDir: string
  keysDir: string
  secretKey?: string
  stepTimeoutMs?: number
}

export class RunRefusedError extends Error {}

export type Service = ReturnType<typeof createService>

export function createService(options: ServiceOptions) {
  const { flowsDir, dataDir, keysDir, secretKey, stepTimeoutMs } = options
  const records = createRecords(dataDir)
  const drafts = createDrafts(dataDir)
  const order = createOrder(dataDir)
  const credentials = createCredentials(dataDir, createSecretKey(keysDir, secretKey))
  const permissions = createPermissions(dataDir)
  const mcpToken = createMcpToken(dataDir)
  const runs = createRuns(records, { stepTimeoutMs })

  const listFlows = async () => {
    const { flows, problems } = await loadFlows(flowsDir)
    return { flows: arrange(flows, await order.read()), problems }
  }

  const findFlow = async (id: string) =>
    (await loadFlows(flowsDir)).flows.find((flow) => flow.id === id)

  async function summarizeFlows() {
    const { flows, problems } = await listFlows()
    const registered = await credentials.list()
    const secretKeyProblem = await credentials.keyProblem()
    const allowed = await permissions.read()
    const summaries: FlowSummary[] = await Promise.all(
      flows.map(async ({ id, definition }) => {
        const origin = originOf(definition)
        const used = requiredCredentials(definition.actions)
        const isRegistered = (name: string) =>
          registered.credentials.some(
            (item) => item.owner === id && item.origin === origin && item.name === name,
          )
        return {
          id,
          name: definition.name,
          description: definition.description,
          fields: definition.fields.map(({ name }) => name),
          origin,
          credentials: used,
          missingCredentials: used.filter((name) => !isRegistered(name)),
          agentAllowed: allowed.has(id),
          definition,
          ...(await records.read(id)),
        }
      }),
    )
    return {
      flows: summaries,
      problems: [
        ...problems,
        ...registered.problems,
        ...(secretKeyProblem ? [{ file: 'secret-key', message: secretKeyProblem }] : []),
      ],
      credentials: registered.credentials,
      secretKeyProblem,
    }
  }

  async function startRun(flow: Flow): Promise<string> {
    const names = requiredCredentials(flow.definition.actions)
    const values = await credentials.read(flow.id, originOf(flow.definition), names)
    const unregistered = names.filter((name) => !values.has(name))
    if (unregistered.length)
      throw new RunRefusedError(`シークレットが登録されていません: ${unregistered.join(', ')}`)
    if (runs.current()) throw new RunRefusedError('別のフローを実行中です')
    const id = crypto.randomUUID()
    void runs.run(flow, values, id).catch(console.error)
    return id
  }

  return {
    flowsDir,
    dataDir,
    stepTimeoutMs,
    records,
    drafts,
    order,
    credentials,
    permissions,
    mcpToken,
    runs,
    listFlows,
    findFlow,
    summarizeFlows,
    startRun,
  }
}
