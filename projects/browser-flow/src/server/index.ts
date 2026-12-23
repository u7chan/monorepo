import { createApp } from './app'
import { dataDir, flowsDir } from './paths'

const { BROWSER_FLOW_SECRET_KEY: secretKey, ...env } = process.env
const hostname = env.HOST || '127.0.0.1'

const server = Bun.serve({
  hostname,
  port: Number(env.PORT || 3000),
  fetch: createApp({ hostname, flowsDir, dataDir, secrets: env, secretKey }).fetch,
})
console.log(`browser-flow: ${server.url}`)
console.log(`flows: ${flowsDir}`)
