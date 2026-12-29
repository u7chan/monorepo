import { raw } from 'hono/html'

// 描画前に適用しないと、保存した外観と違う色が一瞬見える
const themeScript = `
function applyTheme(theme) {
  const fixed = theme === 'light' || theme === 'dark'
  if (fixed) document.documentElement.dataset.theme = theme
  else delete document.documentElement.dataset.theme
  const colors = { light: '#f2f2f7', dark: '#000000' }
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.content = colors[fixed ? theme : meta.dataset.scheme]
  }
}
try { applyTheme(localStorage.getItem('theme')) } catch {}
`

export const Page = () => (
  <>
    {raw('<!doctype html>')}
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>Haas 文字起こし</title>
        <meta name="theme-color" content="#f2f2f7" media="(prefers-color-scheme: light)" data-scheme="light" />
        <meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)" data-scheme="dark" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <script>{raw(themeScript)}</script>
        <link rel="stylesheet" href="/style.css" />
      </head>
      <body>
        <div id="root" />
        <script type="module" src="/client.js" />
      </body>
    </html>
  </>
)
