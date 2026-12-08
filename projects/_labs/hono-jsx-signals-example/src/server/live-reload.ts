import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'

// server を --hot にしない: 接続中の SSE が古い bootId を送り続け、server の変更でブラウザが再読み込みされない
const bootId = crypto.randomUUID()

const readVersion = async () => {
  const bundle = await Bun.file('./static/index.js')
    .stat()
    .catch(() => null)
  return `${bootId}:${bundle?.mtimeMs ?? 0}`
}

export const liveReload = new Hono().get('/', (c) =>
  streamSSE(c, async (stream) => {
    while (!stream.aborted) {
      await stream.writeSSE({ data: await readVersion(), retry: 500 })
      await stream.sleep(500)
    }
  })
)
