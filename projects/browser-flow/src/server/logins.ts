import type { Browser, BrowserContext, Page } from 'playwright'
import type { PageAction } from '../shared/types'
import { locate, openPage, visit, watchTraffic, type Traffic } from './browser'
import type { Credentials } from './credentials/credentials'

export type LoginState = Awaited<ReturnType<BrowserContext['storageState']>>

type KeptLogin = { key: string; url: string; state: LoginState; timer: Timer }

type LoginRequest = {
  owner: string
  url: string
  actions: PageAction[]
  credentials: Credentials
}

type Resumed = { page: Page; traffic: Traffic; settled: boolean }

export type LoginSession = NonNullable<ReturnType<ReturnType<typeof createLogins>['open']>>

const defaultKeepMs = 15 * 60_000

const countLogin = (actions: PageAction[]) =>
  actions.findIndex((action) => action.kind === 'click' && action.endsLogin) + 1

const withoutHash = (url: string) => url.replace(/#.*/s, '')

async function asksLogin(page: Page, actions: PageAction[]): Promise<boolean> {
  const fields = actions.filter(({ kind }) => kind === 'fill')
  const shown = await Promise.all(
    fields.map(({ target }) => locate(page, target).first().isVisible()),
  )
  return shown.includes(true)
}

export function createLogins(keepMs = defaultKeepMs) {
  // ファイルに残さない: パスワードがなくても、この状態だけで会員ページを開ける
  const kept = new Map<string, KeptLogin>()

  function forget(owner: string) {
    clearTimeout(kept.get(owner)?.timer)
    kept.delete(owner)
  }

  function keep(owner: string, login: Omit<KeptLogin, 'timer'>) {
    forget(owner)
    const timer = setTimeout(() => forget(owner), keepMs)
    timer.unref()
    kept.set(owner, { ...login, timer })
  }

  function open({ owner, url, actions, credentials }: LoginRequest) {
    const count = countLogin(actions)
    if (!count) return null
    const keyOf = (operated: PageAction[]) =>
      new Bun.CryptoHasher('sha256')
        .update(JSON.stringify([url, operated.slice(0, count), [...credentials].sort()]))
        .digest('hex')
    let isResumed = false
    let hasExpired = false
    let arrivedAt: string | null = null

    const drop = () => {
      if (isResumed) forget(owner)
    }

    return {
      count,
      drop,
      hasExpired: () => hasExpired,

      async resume(browser: Browser, timeoutMs: number): Promise<Resumed | null> {
        const login = kept.get(owner)
        if (login?.key !== keyOf(actions)) return null
        const page = await openPage(browser, timeoutMs, login.state)
        const traffic = watchTraffic(page)
        try {
          await visit(page, login.url)
          const settled = await traffic.settle()
          // URL だけで決めない: 同じ URL のまま、ログインの欄に変わるサイトがある
          if (
            withoutHash(page.url()) === withoutHash(login.url) &&
            !(await asksLogin(page, actions.slice(0, count)))
          ) {
            isResumed = true
            arrivedAt = login.url
            return { page, traffic, settled }
          }
        } catch {
          // 失敗として投げない: 直接開けないページでも、ログインからなら進める
        }
        hasExpired = true
        forget(owner)
        // 同じページで続けない: 切れた Cookie が残り、最初に開く画面が変わることがある
        await page.close()
        return null
      },

      async arrive(page: Page) {
        // 失敗したログインを覚えない: 次から入力を飛ばし、直したパスワードも試せなくなる
        if (!(await asksLogin(page, actions.slice(0, count)))) arrivedAt = page.url()
      },

      async finish(isSound: boolean, page: Page, operated = actions) {
        if (isResumed && !isSound) return drop()
        if (arrivedAt === null) return
        try {
          // ログインの直後の状態で済ませない: 操作のたびに Cookie を変えるサイトでは、もう使えない
          const state = await page.context().storageState({ indexedDB: true })
          keep(owner, { key: keyOf(operated), url: arrivedAt, state })
        } catch (error) {
          console.error(error)
          forget(owner)
        }
      },
    }
  }

  return { open, forget }
}
