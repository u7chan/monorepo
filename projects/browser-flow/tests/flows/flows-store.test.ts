import { afterEach, beforeEach, expect, it } from 'bun:test'
import {
  errorMessage,
  loadFlows,
  moveFlow,
  runningRun,
  shownFlows,
  watchRuns,
} from '../../src/client/flows/flows-store'

const realFetch = globalThis.fetch
const shown = () => shownFlows().map(({ id }) => id)
let saved: string[]
let requests: string[][]
let failures: number
let release: () => void

beforeEach(async () => {
  saved = ['a', 'b', 'c']
  requests = []
  failures = 0
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    if (input.endsWith('/flows')) return Response.json({ flows: saved.map((id) => ({ id })) })
    const { ids } = JSON.parse(init.body as string) as { ids: string[] }
    requests.push(ids)
    await waiting
    if (failures-- > 0) return new Response('', { status: 500 })
    saved = ids
    return Response.json({ ok: true })
  }) as unknown as typeof fetch
  await loadFlows()
})

afterEach(() => {
  globalThis.fetch = realFetch
  errorMessage.value = ''
})

it('保存を待たずに順番を変え、その間に一覧を読み直しても戻さない', async () => {
  const saving = moveFlow('a', 2)
  await loadFlows()
  expect(shown()).toEqual(['b', 'c', 'a'])
  release()
  await saving
  expect(shown()).toEqual(['b', 'c', 'a'])
})

it('保存できなければ、元の順番に戻して伝える', async () => {
  failures = 1
  release()
  await moveFlow('c', 0)
  expect(shown()).toEqual(['a', 'b', 'c'])
  expect(errorMessage.value).toBe('並び順を保存できませんでした')
})

it('続けて動かしたときは、途中の保存に失敗しても最後の順番を残す', async () => {
  failures = 1
  void moveFlow('a', 1)
  await Bun.sleep(0)
  void moveFlow('a', 2)
  const saving = moveFlow('b', 1)
  release()
  await saving
  expect(requests).toEqual([
    ['b', 'a', 'c'],
    ['c', 'b', 'a'],
  ])
  expect(shown()).toEqual(['c', 'b', 'a'])
  expect(errorMessage.value).toBe('')
})

it('同じ場所に置いたときは保存しない', async () => {
  await moveFlow('b', 1)
  expect(requests).toEqual([])
})

it.each([
  ['読めたときだけ、最後の手順まで成功として見せる', 'new', 'succeeded'],
  ['読めず前回の成功が残っていても、成功として見せない', 'old', undefined],
])('実行が終わったあと、今回の結果を%s', async (_, id, status) => {
  const realSource = globalThis.EventSource
  const source = { onmessage: async (_: { data: string }) => {} }
  globalThis.EventSource = function () {
    return source
  } as unknown as typeof EventSource
  try {
    const lastRun = { id, status: 'succeeded' }
    globalThis.fetch = (async () =>
      Response.json({ flows: [{ id: 'a', lastRun }] })) as unknown as typeof fetch
    await loadFlows()
    if (id === 'old') globalThis.fetch = (async () => new Response('', { status: 500 })) as never
    watchRuns()
    const run = { id: 'new', flowId: 'a', steps: ['1', '2'], step: 1, status: 'running' }
    await source.onmessage({ data: JSON.stringify(run) })
    const ending = source.onmessage({ data: 'null' })
    await Bun.sleep(50)
    expect(runningRun.value?.status).toBe(status as never)
    await ending
    expect(runningRun.value).toBeNull()
  } finally {
    globalThis.EventSource = realSource
  }
})
