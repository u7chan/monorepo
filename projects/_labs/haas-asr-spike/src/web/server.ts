import { resolve } from 'node:path'
import { createApp } from './app'
import { createAuth } from './auth'
import { buildAssets } from './build'
import { createKeyStore } from './keys'

const speechUrl = process.env.SPEECH_URL ?? 'http://127.0.0.1:8080'
const dataDir = process.env.DATA_DIR || resolve(import.meta.dir, '../../data')
const auth = createAuth({ dataDir })
const app = createApp({
  speechUrl,
  auth,
  keys: createKeyStore({ dataDir }),
  allowedHost: process.env.ALLOWED_HOST,
  trustProxy: process.env.TRUST_PROXY === '1',
  ...(await buildAssets()),
})
const server = Bun.serve({
  hostname: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 8791),
  // 既定の 10 秒では処理中に接続が切れる。遅い CPU や順番待ちに備え、Bun の上限にする
  idleTimeout: 255,
  fetch: app.fetch,
})
console.log(`Open http://localhost:${server.port}/ (speech: ${speechUrl})`)
if (auth.state() === 'setup_required') console.log('PIN is not set. Open the page and register it before exposing this server.')
