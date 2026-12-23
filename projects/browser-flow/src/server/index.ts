import { createApp } from './app'
import { dataDir, flowsDir } from './paths'

const { env } = process
const hostname = env.HOST || '127.0.0.1'

const server = Bun.serve({
  hostname,
  port: Number(env.PORT || 3000),
  fetch: createApp({ hostname, flowsDir, dataDir, secrets: env }).fetch,
})
console.log(`browser-flow: ${server.url}`)
console.log(`flows: ${flowsDir}`)
