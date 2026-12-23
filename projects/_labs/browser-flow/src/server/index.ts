import { homedir } from 'node:os'
import { join } from 'node:path'
import { createApp } from './app'

const { env } = process
const hostname = env.HOST || '127.0.0.1'
const flowsDir = env.BROWSER_FLOW_FLOWS_DIR || join(homedir(), '.config/browser-flow/flows')
const dataDir = env.BROWSER_FLOW_DATA_DIR || join(homedir(), '.local/state/browser-flow')

const server = Bun.serve({
  hostname,
  port: Number(env.PORT || 3000),
  fetch: createApp({ hostname, flowsDir, dataDir, secrets: env }).fetch,
})
console.log(`browser-flow: ${server.url}`)
console.log(`flows: ${flowsDir}`)
