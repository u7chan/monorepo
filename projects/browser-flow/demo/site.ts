import { Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { html } from 'hono/html'

export const demoAccount = { id: 'demo-user', password: 'demo-p@ss/word' }

const sessionValue = 'logged-in'
const prices = [
  ['トマト', '128円'],
  ['キャベツ', '198円'],
  ['にんじん', '88円'],
]

export function createDemoSite() {
  const page = (body: unknown) =>
    html`<!doctype html>
      <html lang="ja">
        <meta charset="utf-8" />
        <title>ダミー会員サイト</title>
        <body>
          ${body}
        </body>
      </html>`

  const loginForm = (error = '') =>
    page(html`
      <h1>ログイン</h1>
      <p>${error}</p>
      <form method="post" action="/login">
        <p>
          <label>ID <input name="id" /></label>
        </p>
        <p>
          <label>パスワード <input name="password" type="password" /></label>
        </p>
        <button>ログイン</button>
      </form>
    `)

  return new Hono()
    .get('/prices', (c) =>
      c.html(
        page(html`
          <h1>本日の店頭価格</h1>
          <p>更新: <time id="updated">9:00</time></p>
          <p>
            <label>品名 <input id="word" /></label>
            <button onclick="filterRows()">絞り込む</button>
          </p>
          <script>
            let rows
            function filterRows() {
              rows ??= [...document.querySelectorAll('tr')]
              const word = document.querySelector('#word').value
              document
                .querySelector('tbody')
                .replaceChildren(...rows.filter((row) => row.textContent.includes(word)))
            }
          </script>
          <table>
            ${prices.map(
              ([name, price]) =>
                html`<tr>
                  <td>${name}</td>
                  <td class="price">${price}</td>
                </tr>`,
            )}
          </table>
        `),
      ),
    )
    .get('/login', (c) => c.html(loginForm()))
    .post('/login', async (c) => {
      const { id, password } = await c.req.parseBody()
      if (id !== demoAccount.id || password !== demoAccount.password)
        return c.html(loginForm('ID かパスワードが違います'), 401)
      setCookie(c, 'session', sessionValue, { httpOnly: true })
      return c.redirect('/mypage')
    })
    .get('/mypage', (c) => {
      if (getCookie(c, 'session') !== sessionValue) return c.redirect('/login')
      return c.html(
        page(html`
          <h1>マイページ</h1>
          <p>ID: <span class="member-id">${demoAccount.id}</span></p>
          <p>会員ランク: <span class="rank">ゴールド</span></p>
          <p>ポイント: <span class="point-value">12,480 pt</span></p>
        `),
      )
    })
}
