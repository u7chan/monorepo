import type { Browser, BrowserContext, Page } from 'playwright'
import { operationsOf } from '../shared/login'
import type { PageAction, PageOperation } from '../shared/types'
import { locate, openPage, visit, watchTraffic, type Traffic } from './browser'
import type { Credentials } from './credentials/credentials'

export type LoginState = Awaited<ReturnType<BrowserContext['storageState']>>

type KeptLogin = { key: string; url: string; state: LoginState; timer: Timer }

type LoginRequest = {
  owner: string
  url: string
  actions: PageAction[]
  credentials: Credentials
  fresh?: boolean
}

type FinishOptions = { operated?: PageAction[]; signal?: AbortSignal }

type Resumed = { page: Page; traffic: Traffic; settled: boolean }

export type LoginSession = NonNullable<ReturnType<ReturnType<typeof createLogins>['open']>>

const defaultKeepMs = 15 * 60_000

function countLogin(actions: PageAction[]): number {
  const count = actions.findIndex((action) => action.kind === 'click' && action.endsLogin) + 1
  // 途中の取得まで飛ばさない: ログインの途中で取る値が、2 回目から欠ける
  return actions.slice(0, count).some(({ kind }) => kind === 'extract') ? 0 : count
}

async function asksLogin(page: Page, actions: PageAction[]): Promise<boolean> {
  const fields = actions.filter((action): action is PageOperation => action.kind === 'fill')
  const shown = await Promise.all(
    fields.map(({ target }) => locate(page, target).first().isVisible()),
  )
  return shown.includes(true)
}

export function createLogins(keepMs = defaultKeepMs) {
  // ファイルに残さない: パスワードがなくても、この状態だけで会員ページを開ける
  const kept = new Map<string, KeptLogin>()

  const versions = new Map<string, number>()
  const versionOf = (owner: string) => versions.get(owner) ?? 0

  function remove(owner: string) {
    clearTimeout(kept.get(owner)?.timer)
    kept.delete(owner)
  }

  function forget(owner: string) {
    // 消すだけで済ませない: 先に始まっていた処理が、あとから古い状態を書き戻す
    versions.set(owner, versionOf(owner) + 1)
    remove(owner)
  }

  function keep(owner: string, login: Omit<KeptLogin, 'timer'>) {
    remove(owner)
    const timer = setTimeout(() => remove(owner), keepMs)
    timer.unref()
    kept.set(owner, { ...login, timer })
  }

  function open({ owner, url, actions, credentials, fresh = false }: LoginRequest) {
    if (fresh) forget(owner)
    const count = countLogin(actions)
    if (!count) return null
    const keyOf = (operated: PageAction[]) =>
      new Bun.CryptoHasher('sha256')
        .update(
          JSON.stringify([url, operationsOf(operated.slice(0, count)), [...credentials].sort()]),
        )
        .digest('hex')
    let version = versionOf(owner)
    let used: KeptLogin | undefined
    let replaceable: KeptLogin | undefined
    let isResumed = false
    let hasExpired = false
    let arrivedAt: string | null = null
    let checkpointState: LoginState | null = null

    const removeUsed = () => {
      // 持ち主だけで消さない: 並行して確かめた、新しいログインまで失う
      if (used && kept.get(owner) === used) remove(owner)
    }

    const canKeep = () => {
      const current = kept.get(owner)
      const isReplaced = current !== undefined && current !== replaceable
      return version === versionOf(owner) && !isReplaced
    }

    const drop = () => {
      if (isResumed) removeUsed()
    }

    return {
      count,
      retries: actions.some((action) => action.kind === 'click' && action.retriesLogin),
      drop,
      hasExpired: () => hasExpired,

      restart() {
        drop()
        isResumed = false
        hasExpired = false
        arrivedAt = null
        checkpointState = null
      },

      async resume(browser: Browser, timeoutMs: number): Promise<Resumed | null> {
        const login = kept.get(owner)
        if (fresh || login?.key !== keyOf(actions)) return null
        used = login
        replaceable = login
        // 始めたときの世代で済ませない: 途中で新しくなったログインを使うと、更新された Cookie を残せない
        version = versionOf(owner)
        const page = await openPage(browser, timeoutMs, login.state)
        const traffic = watchTraffic(page)
        try {
          await visit(page, login.url)
          const settled = await traffic.settle()
          // URL だけで決めない: 同じ URL のまま、ログインの欄に変わるサイトがある
          if (page.url() === login.url && !(await asksLogin(page, actions.slice(0, count)))) {
            isResumed = true
            arrivedAt = login.url
            return { page, traffic, settled }
          }
        } catch {
          // 失敗として投げない: 直接開けないページでも、ログインからなら進める
        }
        hasExpired = true
        removeUsed()
        // 同じページで続けない: 切れた Cookie が残り、最初に開く画面が変わることがある
        await page.close()
        return null
      },

      async arrive(page: Page) {
        // 覚える直前に見ない: 後からログインした別の処理の状態を、先の古い状態で上書きする
        replaceable = kept.get(owner)
        // 失敗したログインを覚えない: 次から入力を飛ばし、直したパスワードも試せなくなる
        if (!(await asksLogin(page, actions.slice(0, count)))) arrivedAt = page.url()
      },

      async checkpoint(page: Page) {
        if (arrivedAt === null) return
        checkpointState = await page
          .context()
          .storageState({ indexedDB: true })
          .catch(() => checkpointState)
      },

      keepCheckpoint() {
        if (arrivedAt === null || !checkpointState || !canKeep()) return
        // 読みやすく直した手順をキーにしない: 中止すると画面には届かず、次も元の手順で頼まれる
        keep(owner, { key: keyOf(actions), url: arrivedAt, state: checkpointState })
      },

      async finish(
        isSound: boolean,
        page: Page,
        { operated = actions, signal }: FinishOptions = {},
      ) {
        if (isResumed && !isSound) return drop()
        if (arrivedAt === null) return
        try {
          // ログインの直後の状態で済ませない: 操作のたびに Cookie を変えるサイトでは、もう使えない
          const state = await page.context().storageState({ indexedDB: true })
          if (signal?.aborted || !canKeep()) return
          keep(owner, { key: keyOf(operated), url: arrivedAt, state })
        } catch (error) {
          if (signal?.aborted) return
          console.error(error)
          removeUsed()
        }
      },
    }
  }

  return { open, forget, has: (owner: string) => kept.has(owner) }
}
