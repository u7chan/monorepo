import { createApp } from './app'
import { migrateYamlFlows } from './flows/migrate-yaml'
import { dataDir, flowsDir, keysDir } from './paths'

const { env } = process
const hostname = env.HOST || '127.0.0.1'

await migrateYamlFlows(flowsDir)

const server = Bun.serve({
  hostname,
  port: Number(env.PORT || 3000),
  // 既定の 10 秒にしない: 15 秒ごとの keep-alive の前に、実行を待つ MCP の接続が切れる
  idleTimeout: 60,
  fetch: createApp({
    hostname,
    flowsDir,
    dataDir,
    keysDir,
    secretKey: env.BROWSER_FLOW_SECRET_KEY,
  }).fetch,
})
console.log(`browser-flow: ${server.url}`)
console.log(`flows: ${flowsDir}`)
