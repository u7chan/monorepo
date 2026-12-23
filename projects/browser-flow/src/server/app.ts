import { join } from 'node:path'
import { Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { createApi, type ApiOptions } from './api'
import { createIcons } from './icons'

const projectDir = join(import.meta.dir, '../..')
const loopbackNames = ['localhost', '127.0.0.1', '::1', '[::1]']

export function createApp({ hostname, ...options }: ApiOptions & { hostname: string }) {
  const app = new Hono()
  if (loopbackNames.includes(hostname))
    app.use(async (c, next) => {
      if (!loopbackNames.includes(new URL(c.req.url).hostname)) return c.text('Forbidden', 403)
      await next()
    })
  app.use(csrf())
  app.route('/api', createApi(options))
  app.route('/', createIcons())
  for (const path of ['/', '/edit/:id'])
    app.get(path, () => new Response(Bun.file(join(projectDir, 'src/client/index.html'))))
  for (const name of ['index.js', 'index.css'])
    app.get(`/static/${name}`, () => new Response(Bun.file(join(projectDir, 'static', name))))
  return app
}
