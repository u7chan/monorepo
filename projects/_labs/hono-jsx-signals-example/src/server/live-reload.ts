import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'

// server を --hot にしない: 接続中の SSE が古い bootId を送り続け、server の変更でブラウザが再読み込みされない
const bootId = crypto.randomUUID()

const outputs = ['./static/index.js', './static/index.css']

const readVersion = async () => {
  const modified = await Promise.all(
    outputs.map((path) =>
      Bun.file(path)
        .stat()
        .then(
          (stats) => stats.mtimeMs,
          () => 0
        )
    )
  )
  return [bootId, ...modified].join(':')
}

export const liveReload = new Hono().get('/', (c) =>
  streamSSE(c, async (stream) => {
    while (!stream.aborted) {
      await stream.writeSSE({ data: await readVersion(), retry: 500 })
      await stream.sleep(500)
    }
  })
)
