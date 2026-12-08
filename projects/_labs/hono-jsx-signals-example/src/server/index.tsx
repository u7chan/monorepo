import { Hono } from 'hono'
import { serveStatic } from '@hono/bun'
import { jsxRenderer } from 'hono/jsx-renderer'
import { liveReload } from './live-reload'

const app = new Hono()

app.use('/static/*', serveStatic({ root: './' }))
app.route('/live-reload', liveReload)

app.use(
  jsxRenderer(({ children }) => (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>hono-jsx-signals-example</title>
        <link rel="stylesheet" href="/static/index.css" />
        <script type="module" src="/static/index.js"></script>
      </head>
      <body>
        <nav>
          <a href="/">Counter</a> | <a href="/bench">Bench</a>
        </nav>
        {children}
      </body>
    </html>
  ))
)

app.get('/', (c) => c.render(<main id="root"></main>))
app.get('/bench', (c) => c.render(<main id="bench"></main>))

export default app
