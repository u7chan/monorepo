import { join } from 'node:path'
import { Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { createApi } from './api'
import { createIcons } from './icons'
import { createMcp } from './mcp/mcp'
import { createService, type ServiceOptions } from './service'

const projectDir = join(import.meta.dir, '../..')
const loopbackNames = ['localhost', '127.0.0.1', '::1', '[::1]']

type AppOptions = ServiceOptions & { hostname: string; mcpWaitMs?: number }

export function createApp({ hostname, mcpWaitMs, ...options }: AppOptions) {
  const service = createService(options)
  const app = new Hono()
  if (loopbackNames.includes(hostname))
    app.use(async (c, next) => {
      if (!loopbackNames.includes(new URL(c.req.url).hostname)) return c.text('Forbidden', 403)
      await next()
    })
  app.use(csrf())
  app.route('/api', createApi(service))
  app.route('/mcp', createMcp(service, mcpWaitMs))
  app.route('/', createIcons())
  for (const path of ['/', '/edit/:id'])
    app.get(path, () => new Response(Bun.file(join(projectDir, 'src/client/index.html'))))
  for (const name of ['index.js', 'index.css'])
    app.get(`/static/${name}`, () => new Response(Bun.file(join(projectDir, 'static', name))))
  return app
}
