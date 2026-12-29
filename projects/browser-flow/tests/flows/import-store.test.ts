import { afterEach, beforeEach, expect, it } from 'bun:test'
import {
  chooseFiles,
  closeImport,
  confirmImport,
  importing,
} from '../../src/client/flows/import-store'

const realFetch = globalThis.fetch
const file = (name: string) => new File([name], name)
const shown = () => importing.value?.map(({ file, error }) => [file, error])
let release: () => void

beforeEach(() => {
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    if (input.endsWith('/flows')) return Response.json({ flows: [], drafts: [], problems: [] })
    const { source } = JSON.parse(init.body as string) as { source: string }
    if (input.endsWith('/check'))
      return Response.json({ name: source, steps: [], retriesAfter: null, credentials: [] })
    await waiting
    return source.includes('失敗')
      ? Response.json({ error: '書き込めません' }, { status: 500 })
      : Response.json({ id: 'a' }, { status: 201 })
  }) as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  closeImport()
})

it('追加できなかったものだけを残す', async () => {
  await chooseFiles([file('成功'), file('失敗')])
  release()
  await confirmImport()
  expect(shown()).toEqual([['失敗', '書き込めません']])
})

it('追加の途中で別のファイルを選んでも、その確認と、失敗したものを残す', async () => {
  await chooseFiles([file('成功'), file('失敗')])
  const sending = confirmImport()
  closeImport()
  await chooseFiles([file('次')])
  release()
  await sending
  expect(shown()).toEqual([
    ['失敗', '書き込めません'],
    ['次', ''],
  ])
})
