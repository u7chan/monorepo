import { createApp } from './app'
import { buildAssets } from './build'

const speechUrl = process.env.SPEECH_URL ?? 'http://127.0.0.1:8080'
const app = createApp({ speechUrl, allowedHost: process.env.ALLOWED_HOST, ...(await buildAssets()) })
const server = Bun.serve({
  hostname: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 8791),
  // 既定の 10 秒では処理中に接続が切れる。遅い CPU や順番待ちに備え、Bun の上限にする
  idleTimeout: 255,
  fetch: app.fetch,
})
console.log(`Open http://localhost:${server.port}/ (speech: ${speechUrl})`)
