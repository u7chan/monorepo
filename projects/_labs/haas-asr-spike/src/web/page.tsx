import { raw } from 'hono/html'

const applyTheme = `try{const t=localStorage.getItem('theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch{}`

export const Page = () => (
  <>
    {raw('<!doctype html>')}
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>Haas 文字起こし</title>
        <link rel="icon" href="data:," />
        <script>{raw(applyTheme)}</script>
        <link rel="stylesheet" href="/style.css" />
      </head>
      <body>
        <div id="root" />
        <script type="module" src="/client.js" />
      </body>
    </html>
  </>
)
