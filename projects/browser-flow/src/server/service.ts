import { arrange } from '../shared/flow-order'
import type { FlowSummary } from '../shared/types'
import { createCredentials } from './credentials/credentials'
import { createSecretKey } from './credentials/secret-key'
import { createDrafts } from './drafts'
import { requiredCredentials, requiredSecrets, type Flow } from './flows/definition'
import { loadFlows } from './flows/load'
import { createOrder } from './flows/order'
import { createPermissions } from './mcp/permissions'
import { createMcpToken } from './mcp/token'
import { createRecords } from './runs/records'
import { createRuns } from './runs/runs'
import type { Secrets } from './runs/secrets'

export type ServiceOptions = {
  flowsDir: string
  dataDir: string
  keysDir: string
  secrets: Secrets
  secretKey?: string
  stepTimeoutMs?: number
}

export class RunRefusedError extends Error {}

export type Service = ReturnType<typeof createService>

export function createService(options: ServiceOptions) {
  const { flowsDir, dataDir, keysDir, secrets, secretKey, stepTimeoutMs } = options
  const records = createRecords(dataDir)
  const drafts = createDrafts(dataDir)
  const order = createOrder(dataDir)
  const credentials = createCredentials(dataDir, createSecretKey(keysDir, secretKey))
  const permissions = createPermissions(dataDir)
  const mcpToken = createMcpToken(dataDir)
  const runs = createRuns(records, { secrets, stepTimeoutMs })

  const listFlows = async () => {
    const { flows, problems } = await loadFlows(flowsDir)
    return { flows: arrange(flows, await order.read()), problems }
  }

  const findFlow = async (id: string) =>
    (await loadFlows(flowsDir)).flows.find((flow) => flow.id === id)

  const missingSecrets = (flow: Flow) => requiredSecrets(flow).filter((name) => !secrets[name])

  async function summarizeFlows() {
    const { flows, problems } = await listFlows()
    const registered = await credentials.list()
    const secretKeyProblem = await credentials.keyProblem()
    const allowed = await permissions.read()
    const missingCredentials = (flow: Flow) =>
      requiredCredentials(flow).filter(
        (name) =>
          !registered.credentials.some(
            (item) => item.owner === flow.id && item.origin === flow.baseUrl && item.name === name,
          ),
      )
    const summaries: FlowSummary[] = await Promise.all(
      flows.map(async (flow) => ({
        id: flow.id,
        name: flow.name,
        description: flow.description,
        fields: flow.steps.flatMap((step) =>
          step.kind === 'extract' ? [...step.fields.keys()] : [],
        ),
        missingSecrets: missingSecrets(flow),
        origin: flow.baseUrl,
        credentials: requiredCredentials(flow),
        missingCredentials: missingCredentials(flow),
        agentAllowed: allowed.has(flow.id),
        editable: flow.editable,
        ...(await records.read(flow.id)),
      })),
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
    const missing = missingSecrets(flow)
    if (missing.length)
      throw new RunRefusedError(`環境変数が設定されていません: ${missing.join(', ')}`)
    const names = requiredCredentials(flow)
    const values = await credentials.read(flow.id, flow.baseUrl, names)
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
