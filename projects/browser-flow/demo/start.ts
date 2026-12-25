import { cp, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerDemoAccounts } from './accounts'
import { createDemoSite } from './site'

const dir = await mkdtemp(join(tmpdir(), 'browser-flow-demo-'))
await cp(join(import.meta.dir, 'flows'), join(dir, 'flows'), { recursive: true })

const site = Bun.serve({ hostname: '127.0.0.1', port: 3001, fetch: createDemoSite().fetch })
await registerDemoAccounts(join(dir, 'data'), join(dir, 'keys'), site.url.origin)

Object.assign(process.env, {
  BROWSER_FLOW_FLOWS_DIR: join(dir, 'flows'),
  BROWSER_FLOW_DATA_DIR: join(dir, 'data'),
  BROWSER_FLOW_KEYS_DIR: join(dir, 'keys'),
  // 外の鍵を使わない: デモのシークレットを、上で作った鍵で復号できなくなる
  BROWSER_FLOW_SECRET_KEY: '',
})

await import('../src/server/index')
