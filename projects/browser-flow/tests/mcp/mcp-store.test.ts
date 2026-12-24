import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { errorMessage, flowList } from '../../src/client/flows/flows-store'
import { allowAgent, changingPermission } from '../../src/client/mcp/mcp-store'
import type { FlowList } from '../../src/shared/types'

const realFetch = globalThis.fetch
let sent: unknown[]
let putStatus: number

const isAllowed = () => flowList.value?.flows.map(({ agentAllowed }) => agentAllowed)

beforeEach(() => {
  sent = []
  putStatus = 200
  flowList.value = {
    flows: [
      { id: 'a', agentAllowed: false },
      { id: 'b', agentAllowed: false },
    ],
  } as FlowList
  globalThis.fetch = (async (_: unknown, init: RequestInit = {}) => {
    if (init.method !== 'PUT') return new Response(null, { status: 503 })
    sent.push(JSON.parse(init.body as string))
    return Response.json({}, { status: putStatus })
  }) as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  flowList.value = null
  errorMessage.value = ''
})

describe('一覧を読み直せないとき', () => {
  it('保存できた許可を表示に残し、次の操作で外せる', async () => {
    await allowAgent('a', true)
    expect(isAllowed()).toEqual([true, false])
    expect(errorMessage.value).toBe('フローの一覧を取得できません')
    expect(changingPermission.value).toBe(false)
    await allowAgent('a', !isAllowed()![0])
    expect(isAllowed()).toEqual([false, false])
    expect(sent).toEqual([{ allowed: true }, { allowed: false }])
  })

  it('保存できなかった許可は、表示を変えずに知らせる', async () => {
    putStatus = 500
    await allowAgent('a', true)
    expect(isAllowed()).toEqual([false, false])
    expect(errorMessage.value).toBe('Agent の許可を変えられませんでした')
  })
})
