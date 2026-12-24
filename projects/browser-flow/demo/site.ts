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

const topics = [
  ['駅前の図書館が改装を終えて再開', true],
  ['週末は各地で気温が下がる見込み', true],
  ['市営バスが新しい路線を試験運行', false],
  ['商店街の福引き、今年は三日間', false],
  ['高校生が作った地図アプリが話題', false],
  ['港の朝市、開始時刻を一時間早める', false],
  ['動物園のペンギンに赤ちゃん誕生', false],
  ['古い映画館で無声映画の上映会', false],
] as const
const articles = [
  {
    title: '自転車の駐輪場、アプリで空きを確認',
    source: 'ダミー新聞',
    comments: '1,204件',
    tags: ['交通', 'アプリ'],
  },
  {
    title: '地元の野菜を使った給食が人気',
    source: '架空タイムズ',
    comments: null,
    tags: ['食', '学校', '地域'],
  },
  { title: '川沿いの遊歩道に新しいベンチ', source: '見本ニュース', comments: '38件', tags: [] },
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
    .get('/news', (c) =>
      c.html(
        page(html`
          <h1>ニュース</h1>
          <ul class="topics">
            ${topics.map(
              ([title, isNew]) =>
                html`<li>
                  <a href="#" class="${isNew ? 'is-new' : ''}">${title}</a>
                  ${isNew ? html`<small>NEW</small>` : ''}
                </li>`,
            )}
          </ul>
          <h2>新着</h2>
          <ul class="articles">
            ${articles.map(
              ({ title, source, comments, tags }) =>
                html`<li>
                  <p class="title">${title}</p>
                  <p>
                    <span class="source">${source}</span>
                    ${comments ? html`<span class="comments">${comments}</span>` : ''}
                  </p>
                  <p>${tags.map((tag) => html`<a class="tag" href="#">${tag}</a> `)}</p>
                </li>`,
            )}
          </ul>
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
