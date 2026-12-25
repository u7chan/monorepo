import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDemoSite } from '../demo/site'
import { parseFlow } from '../src/server/flows/definition'
import { inspectPage } from '../src/server/pages/inspect'
import type { PageAction, PageField, PageFlow } from '../src/shared/types'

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

export async function demoFlow(
  id: 'demo-mypage' | 'demo-login-failure' | 'demo-news',
  origin: string,
) {
  const source = await readFile(join(import.meta.dir, `../demo/flows/${id}.json`), 'utf8')
  return parseFlow(source.replace('http://127.0.0.1:3001', origin))
}

export const flowWith = (
  url: string,
  fields: Record<string, string> | PageField[],
  actions: PageAction[] = [],
): PageFlow => ({
  url,
  name: 'テスト',
  description: 'テスト用',
  actions,
  fields: Array.isArray(fields)
    ? fields
    : Object.entries(fields).map(([name, css]) => ({ name, css })),
  screenshots: true,
})

export const click = (name: string): PageAction => ({
  kind: 'click',
  target: { by: 'role', role: 'button', name },
})

export const type = (label: string, text: string): PageAction => ({
  kind: 'fill',
  target: { by: 'label', label },
  text,
})

export const fillSecret = (label: string, credential = label): PageAction => ({
  kind: 'fill',
  target: { by: 'label', label },
  credential,
})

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

export async function colorAt({ image, x, y }: { image: string; x: number; y: number }) {
  const source = new Image()
  source.src = `data:image/jpeg;base64,${image}`
  await source.decode()
  const context = new OffscreenCanvas(source.width, source.height).getContext('2d')!
  context.drawImage(source, 0, 0)
  return [...context.getImageData(x, y, 1, 1).data.slice(0, 3)].map((value) =>
    value > 127 ? 255 : 0,
  )
}
