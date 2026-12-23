import { cp, mkdtemp } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDemoSite, demoAccount } from './site'

const dir = await mkdtemp(join(tmpdir(), 'browser-flow-demo-'))
await cp(join(import.meta.dir, 'flows'), join(dir, 'flows'), { recursive: true })

Bun.serve({ hostname: '127.0.0.1', port: 3001, fetch: createDemoSite().fetch })

Object.assign(process.env, {
  BROWSER_FLOW_FLOWS_DIR: join(dir, 'flows'),
  BROWSER_FLOW_DATA_DIR: join(dir, 'data'),
  BROWSER_FLOW_SECRET_KEY: randomBytes(32).toString('hex'),
  DEMO_ID: demoAccount.id,
  DEMO_PASSWORD: demoAccount.password,
  DEMO_WRONG_PASSWORD: 'wrong-password',
})

await import('../src/server/index')
