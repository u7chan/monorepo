import { expect, it } from 'bun:test'
import { createRecords } from '../../src/server/runs/records'
import { createRuns } from '../../src/server/runs/runs'
import { flowWith, servePage, temporaryDir } from '../helpers'

it('結果を保存している間は、中止を受け付けず、次の実行も始めない', async () => {
  const records = createRecords(await temporaryDir())
  const saving = Promise.withResolvers<void>()
  const saved = Promise.withResolvers<void>()
  const runs = createRuns(
    {
      ...records,
      async save(...args) {
        saving.resolve()
        await saved.promise
        return records.save(...args)
      },
    },
    { stepTimeoutMs: 1500 },
  )
  const page = servePage('<p>42</p>')
  try {
    const flow = { id: 'a', definition: flowWith(page.origin, { 値: 'p' }) }
    const running = runs.run(flow, new Map(), 'first')
    await saving.promise
    expect(runs.stop('first')).toBe(false)
    await expect(runs.run(flow, new Map())).rejects.toThrow()
    saved.resolve()
    expect((await running).status).toBe('succeeded')
  } finally {
    await page.stop()
  }
})
