import type { Page, Request } from 'playwright'
import type {
  PageAction,
  PageField,
  PageShot,
  PageView,
  RowValue,
  TakenValues,
} from '../../shared/types'
import { openBrowser, openPage, visit, watchTraffic } from '../browser'
import type { Credentials } from '../credentials/credentials'
import { requiredCredentials } from '../flows/definition'
import type { LoginSession } from '../logins'
import { createMask } from '../runs/secrets'
import type { SavedPlace, SavedRows } from './collect'
import { operate, OperationError, type Secrecy } from './operate'
import { takeShot } from './photo'
import type { SavedList } from './request'
import { takeRows, valueOf, type RowPlace } from './rows'

const savedTimeoutMs = 3000

function findSaved(page: Page, saved: string[], timeoutMs: number): Promise<SavedPlace[]> {
  return Promise.all(
    saved.map(async (css) => {
      const place = page.locator(css)
      try {
        await place.first().waitFor({ state: 'attached', timeout: timeoutMs })
        const elements = await place.elementHandles()
        return { css, element: elements.length === 1 ? elements[0]! : null }
      } catch {
        return { css, element: null }
      }
    }),
  )
}

async function findRows(page: Page, list: SavedList): Promise<SavedRows> {
  const rows = await page
    .locator(list.css)
    .elementHandles()
    .catch(() => [])
  return { ...list, rows }
}

async function readList(
  page: Page,
  { cells, ...list }: SavedList,
  timeoutMs: number,
): Promise<RowValue[][] | null> {
  const place: RowPlace = { ...list, cells: cells.map((cell) => ({ name: null, ...cell })) }
  try {
    const { rows } = await takeRows(page, '一覧', place, timeoutMs)
    return rows.map((row) =>
      row.map((taken) => (Array.isArray(taken) ? taken.map(valueOf) : taken && valueOf(taken))),
    )
  } catch {
    return null
  }
}

function readSaved(places: { css: string; element: Node | null }[]) {
  return places.map(({ css, element }) => ({
    css,
    taken: element && {
      content: (element as HTMLElement).innerText ?? element.textContent ?? '',
      image: element instanceof HTMLImageElement ? element.currentSrc || element.src : null,
    },
  }))
}

function belongsTo(page: Page, request: Request): boolean {
  try {
    return request.frame().page() === page
  } catch {
    // 新しいタブの最初の通信は、タブより先に届くことがある
    return false
  }
}

type Inspection = {
  url: string
  actions?: PageAction[]
  saved?: string[]
  lists?: SavedList[]
}

type InspectOptions = {
  timeoutMs?: number
  credentials?: Credentials
  login?: LoginSession | null
  onResume?: (count: number) => void
  onShot?: (shot: PageShot) => void
  signal?: AbortSignal
}

const placesIn = (fields: PageField[]) => ({
  saved: fields.filter(({ list }) => !list).map(({ css }) => css),
  lists: fields.flatMap(({ css, list }) =>
    list
      ? [
          {
            css,
            skip: list.skip,
            limit: list.limit,
            cells: list.cells.map((cell) => ({
              css: cell.css,
              many: !!cell.many,
              required: cell.required,
            })),
          },
        ]
      : [],
  ),
})

export async function inspectPage(
  { url, actions = [], saved = [], lists = [] }: Inspection,
  {
    timeoutMs = 15_000,
    credentials = new Map(),
    login = null,
    onResume,
    onShot,
    signal,
  }: InspectOptions = {},
): Promise<PageView> {
  const used = requiredCredentials(actions).flatMap((name) => credentials.get(name) ?? [])
  const mask = createMask(used)
  const browser = await openBrowser()
  const operated: PageAction[] = []
  const onAbort = () => {
    // ここで状態を読まない: 読み終わるまでの間に、待っていた操作が実行される
    login?.keepCheckpoint()
    void browser.close().catch(console.error)
  }
  signal?.addEventListener('abort', onAbort)
  try {
    signal?.throwIfAborted()
    const resumed = await login?.resume(browser, timeoutMs)
    const page = resumed?.page ?? (await openPage(browser, timeoutMs))
    const traffic = resumed?.traffic ?? watchTraffic(page)
    if (!resumed) await visit(page, url)
    let settled = resumed?.settled ?? (await traffic.settle())
    const skipped = resumed ? login!.count : 0
    if (resumed) onResume?.(skipped)
    const secrecy: Secrecy = {
      origin: new URL(url).origin,
      credentials,
      mask,
      filled: [],
      isResumed: skipped > 0,
    }
    let opensTab = false
    page.on('popup', () => {
      opensTab = true
    })
    // popup だけで見分けない: 新しいタブが最初の応答を受け取るまで届かない
    page.context().on('request', (request) => {
      if (request.isNavigationRequest() && !belongsTo(page, request)) opensTab = true
    })
    const shots: PageShot[] = []
    const addShot = (shot: PageShot) => {
      shots.push(shot)
      onShot?.(shot)
    }
    const waitMs = Math.min(timeoutMs, savedTimeoutMs)
    const midway: TakenValues[] = []
    let isSound = true
    async function takeValues(saved: string[], savedLists: SavedList[]): Promise<TakenValues> {
      const places = await findSaved(page, saved, waitMs)
      const listValues = await Promise.all(savedLists.map((list) => readList(page, list, waitMs)))
      const lists = await Promise.all(savedLists.map((list) => findRows(page, list)))
      addShot({ ...(await takeShot(page, secrecy, { places, lists })), settled })
      const texts = (await page.evaluate(readSaved, places)).map(({ css, taken }) => ({
        css,
        text: taken && valueOf(taken),
      }))
      if (texts.some(({ text }) => text === null) || listValues.includes(null)) isSound = false
      return {
        saved: texts.map(({ css, text }) => ({ css, text: text && mask(text) })),
        lists: listValues.map(
          (rows) =>
            rows &&
            rows.map((row) =>
              row.map((value) => (Array.isArray(value) ? value.map(mask) : value && mask(value))),
            ),
        ),
      }
    }
    operated.push(...actions.slice(0, skipped))
    for (const action of actions.slice(skipped)) {
      signal?.throwIfAborted()
      await login?.checkpoint(page)
      if (action.kind === 'extract') {
        const { saved, lists } = placesIn(action.fields)
        midway.push(await takeValues(saved, lists))
        operated.push(action)
        continue
      }
      const target = 'target' in action ? action.target : undefined
      addShot({ ...(await takeShot(page, secrecy, { target })), settled })
      signal?.throwIfAborted()
      try {
        const readable = await operate(page, action, secrecy)
        settled = await traffic.settle()
        if (opensTab)
          throw new OperationError(
            '新しいタブが開く操作には対応していません。開いた先の URL から始めてください',
          )
        operated.push(readable)
        if (operated.length === login?.count) await login.arrive(page)
      } catch (error) {
        if (!(error instanceof OperationError)) throw error
        // 失敗として投げない: 止まった手順を直すには、その直前までの写真が要る
        const title = mask(await page.title())
        const stopped = mask(error.message)
        await login?.finish(false, page, { operated })
        return { title, shots, actions: operated, stopped, midway, saved: [], lists: [] }
      }
    }
    await login?.checkpoint(page)
    const last = await takeValues(saved, lists)
    await login?.finish(isSound, page, { operated })
    return {
      title: mask(await page.title()),
      shots,
      actions: operated,
      stopped: null,
      midway,
      ...last,
    }
  } catch (error) {
    if (!signal?.aborted) login?.drop()
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
    await browser.close().catch(console.error)
  }
}
