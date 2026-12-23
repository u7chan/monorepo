import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDemoSite, demoAccount } from './site'

Bun.serve({ hostname: '127.0.0.1', port: 3001, fetch: createDemoSite().fetch })

Object.assign(process.env, {
  BROWSER_FLOW_FLOWS_DIR: join(import.meta.dir, 'flows'),
  BROWSER_FLOW_DATA_DIR: await mkdtemp(join(tmpdir(), 'browser-flow-demo-')),
  DEMO_ID: demoAccount.id,
  DEMO_PASSWORD: demoAccount.password,
  DEMO_WRONG_PASSWORD: 'wrong-password',
})

await import('../src/server/index')
