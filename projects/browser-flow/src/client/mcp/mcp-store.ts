import { signal } from 'hono/jsx/signal'
import { api } from '../api'
import { isSignedOut } from '../auth/auth-store'
import { errorMessage, flowList, loadFlows } from '../flows/flows-store'

export const mcpOpen = signal(false)
export const newToken = signal('')
export const confirmingToken = signal<'reissue' | 'revoke' | null>(null)
export const sendingToken = signal(false)
export const mcpError = signal('')
export const changingPermission = signal(false)

export const mcpUrl = () => `${location.origin}/mcp`

export function openMcp() {
  newToken.value = ''
  confirmingToken.value = null
  mcpError.value = ''
  mcpOpen.value = true
}

export function closeMcp() {
  mcpOpen.value = false
  newToken.value = ''
}

// 一覧の読み直しだけに任せない: 読み直しに失敗すると、保存できた変更が画面に出ない
function showIssuedAt(mcpTokenIssuedAt: string | null) {
  if (flowList.value) flowList.value = { ...flowList.value, mcpTokenIssuedAt }
}

async function send(failure: string, action: () => Promise<string | void>) {
  if (sendingToken.value) return
  sendingToken.value = true
  confirmingToken.value = null
  mcpError.value = ''
  try {
    const error = await action()
    await loadFlows()
    if (error) mcpError.value = error
  } catch {
    mcpError.value = failure
  } finally {
    sendingToken.value = false
  }
}

export const issueToken = () =>
  send('トークンを発行できませんでした', async () => {
    const issuedAt = flowList.value?.mcpTokenIssuedAt ?? null
    const response = await api['mcp-token'].$post({ json: { issuedAt } })
    if (isSignedOut(response)) return
    const result = await response.json()
    if ('error' in result) {
      newToken.value = ''
      return result.error
    }
    showIssuedAt(result.issuedAt)
    if (mcpOpen.value) newToken.value = result.token
  })

export const revokeToken = () =>
  send('トークンを失効できませんでした', async () => {
    const response = await api['mcp-token'].$delete()
    if (isSignedOut(response)) return
    if (!response.ok) throw new Error(String(response.status))
    showIssuedAt(null)
    newToken.value = ''
  })

// 一覧の読み直しだけに任せない: 読み直しに失敗すると、許可したフローがオフのまま見える
function showPermission(id: string, agentAllowed: boolean) {
  const list = flowList.value
  if (!list) return
  const flows = list.flows.map((flow) => (flow.id === id ? { ...flow, agentAllowed } : flow))
  flowList.value = { ...list, flows }
}

export async function allowAgent(id: string, allowed: boolean) {
  if (changingPermission.value) return
  changingPermission.value = true
  try {
    const response = await api.flows[':id'].agent.$put({ param: { id }, json: { allowed } })
    if (isSignedOut(response)) return
    if (!response.ok) throw new Error(String(response.status))
    showPermission(id, allowed)
    await loadFlows()
  } catch {
    await loadFlows()
    errorMessage.value = 'Agent の許可を変えられませんでした'
  } finally {
    changingPermission.value = false
  }
}
