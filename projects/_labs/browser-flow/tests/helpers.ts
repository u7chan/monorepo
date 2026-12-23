import { setDefaultTimeout } from 'bun:test'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDemoSite, demoAccount } from '../demo/site'
import { parseFlow } from '../src/server/flows/definition'
import { inspectPage } from '../src/server/pages/inspect'

setDefaultTimeout(20_000)

export const demoSecrets = {
  DEMO_ID: demoAccount.id,
  DEMO_PASSWORD: demoAccount.password,
  DEMO_WRONG_PASSWORD: 'wrong-password',
}

export function temporaryDir() {
  return mkdtemp(join(tmpdir(), 'browser-flow-test-'))
}

export function serve(fetch: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch })
  return { origin: server.url.origin, stop: () => server.stop(true) }
}

export function serveDemoSite() {
  return serve(createDemoSite().fetch)
}

export function servePage(body: string) {
  return serve(
    () => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
  )
}

export async function inspectLast(...page: Parameters<typeof inspectPage>) {
  const { shots, ...view } = await inspectPage(...page)
  return { ...view, ...shots.at(-1)! }
}

export async function demoFlowSource(name: 'mypage' | 'login-failure', origin: string) {
  const source = await readFile(join(import.meta.dir, `../demo/flows/${name}.yaml`), 'utf8')
  return source.replace('http://127.0.0.1:3001', origin)
}

export function flowWithSteps(origin: string, steps: string) {
  return parseFlow(
    `id: test\nname: テスト\ndescription: テスト用\nbaseUrl: ${origin}\nsteps:\n${steps}`,
  )
}

type App = { request: (url: string, init?: RequestInit) => Response | Promise<Response> }

export function submitPin(
  app: App,
  action: 'register' | 'login',
  pin: unknown = '012345',
  headers: Record<string, string> = {},
) {
  return app.request(`http://127.0.0.1:3000/api/auth/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ pin }),
  })
}

export function cookieOf(response: Response) {
  return response.headers.get('Set-Cookie')!.split(';')[0]!
}

export async function registerPin(app: App) {
  return cookieOf(await submitPin(app, 'register'))
}
