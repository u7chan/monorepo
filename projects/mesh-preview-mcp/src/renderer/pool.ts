import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { type Browser, chromium, type Page } from "playwright"
import type {
  InspectResult,
  ViewportInspectJob,
  ViewportRenderJob,
  ViewportRenderOutput,
} from "../shared/types"

export class RendererError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RendererError"
  }
}

export type RendererPoolOptions = {
  concurrency?: number
  timeoutMs?: number
  recycleEvery?: number
  maxQueueLength?: number
  viewportBundlePath?: string
  viewportEntryPath?: string
}

type WorkerState = {
  page: Page
  renderCount: number
  busy: boolean
}

type QueuedTask<T> = {
  run: (page: Page) => Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
}

const VIEWPORT_ORIGIN = "http://viewport.local"
const VIEWPORT_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;overflow:hidden;background:#e8edf3;">
  <script src="/viewport.js"></script>
</body>
</html>`

async function loadViewportBundle(
  bundlePath: string,
  entryPath: string,
): Promise<string> {
  if (existsSync(bundlePath)) {
    return readFileSync(bundlePath, "utf8")
  }
  const built = await Bun.build({
    entrypoints: [entryPath],
    target: "browser",
    minify: true,
  })
  if (!built.success || !built.outputs[0]) {
    const details = built.logs.map((l) => l.message).join("\n")
    throw new RendererError(
      `Viewport バンドルのビルドに失敗しました:\n${details}`,
    )
  }
  return await built.outputs[0].text()
}

export function createRendererPool(options: RendererPoolOptions = {}) {
  const concurrency = Math.max(1, options.concurrency ?? 1)
  const timeoutMs = options.timeoutMs ?? 15_000
  const recycleEvery = options.recycleEvery ?? 500
  const maxQueueLength = options.maxQueueLength ?? 32

  const projectRoot = resolve(import.meta.dir, "../..")
  const bundlePath =
    options.viewportBundlePath ?? resolve(projectRoot, "static/main.js")
  const entryPath =
    options.viewportEntryPath ??
    resolve(projectRoot, "src/renderer/viewport/main.ts")

  let browser: Browser | null = null
  let browserLaunchPromise: Promise<Browser> | null = null
  let bundleSource: string | null = null
  let workers: WorkerState[] = []
  let initPromise: Promise<void> | null = null
  let closed = false

  const queue: QueuedTask<unknown>[] = []

  async function ensureBrowser(): Promise<Browser> {
    if (closed) {
      throw new RendererError("Renderer pool は既に停止しています。")
    }
    if (browser?.isConnected()) return browser
    if (browserLaunchPromise) return browserLaunchPromise

    const launching = chromium
      .launch({
        headless: true,
        args: [
          "--use-gl=angle",
          "--use-angle=swiftshader",
          "--enable-unsafe-swiftshader",
          "--ignore-gpu-blocklist",
          "--disable-dev-shm-usage",
        ],
      })
      .then(async (launched) => {
        if (closed) {
          await launched.close().catch(() => {})
          throw new RendererError("Renderer pool は既に停止しています。")
        }
        browser = launched
        return launched
      })
      .finally(() => {
        if (browserLaunchPromise === launching) {
          browserLaunchPromise = null
        }
      })

    browserLaunchPromise = launching
    return launching
  }

  async function createWorkerPage(b: Browser, js: string): Promise<Page> {
    if (closed) {
      throw new RendererError("Renderer pool は既に停止しています。")
    }
    const page = await b.newPage({ viewport: { width: 1024, height: 1024 } })
    try {
      if (closed) {
        throw new RendererError("Renderer pool は既に停止しています。")
      }
      await page.route("**/*", async (route) => {
        const url = route.request().url()
        if (url === `${VIEWPORT_ORIGIN}/` || url === VIEWPORT_ORIGIN) {
          await route.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body: VIEWPORT_HTML,
          })
          return
        }
        if (url === `${VIEWPORT_ORIGIN}/viewport.js`) {
          await route.fulfill({
            status: 200,
            contentType: "application/javascript; charset=utf-8",
            body: js,
          })
          return
        }
        await route.abort()
      })

      await page.goto(`${VIEWPORT_ORIGIN}/`, { waitUntil: "load" })
      if (closed) {
        throw new RendererError("Renderer pool は既に停止しています。")
      }
      const ok = await page.evaluate(() =>
        Boolean(window.__MESH_PREVIEW__?.ping().ok),
      )
      if (!ok) {
        throw new RendererError(
          "Viewport 初期化に失敗しました (__MESH_PREVIEW__ 未定義)",
        )
      }
      return page
    } catch (error) {
      await page.close().catch(() => {})
      throw error
    }
  }

  async function ensureInitialized() {
    if (closed) {
      throw new RendererError("Renderer pool は既に停止しています。")
    }
    if (workers.length === concurrency && browser?.isConnected()) return
    if (initPromise) return initPromise

    initPromise = (async () => {
      if (!bundleSource) {
        bundleSource = await loadViewportBundle(bundlePath, entryPath)
      }
      const b = await ensureBrowser()
      while (workers.length < concurrency) {
        const page = await createWorkerPage(b, bundleSource)
        if (closed) {
          await page.close().catch(() => {})
          throw new RendererError("Renderer pool は既に停止しています。")
        }
        workers.push({ page, renderCount: 0, busy: false })
      }
    })().finally(() => {
      initPromise = null
    })

    await initPromise
  }

  async function recreateWorker(worker: WorkerState) {
    await worker.page.close().catch(() => {})
    if (closed) return
    const b = await ensureBrowser()
    if (!bundleSource) {
      bundleSource = await loadViewportBundle(bundlePath, entryPath)
    }
    const nextPage = await createWorkerPage(b, bundleSource)
    if (closed) {
      await nextPage.close().catch(() => {})
      return
    }
    worker.page = nextPage
    worker.renderCount = 0
  }

  function withTimeout<T>(promise: Promise<T>): Promise<T> {
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        rejectPromise(
          new RendererError(
            `レンダリングがタイムアウトしました (${timeoutMs}ms)`,
          ),
        )
      }, timeoutMs)
      promise.then(
        (value) => {
          clearTimeout(timer)
          resolvePromise(value)
        },
        (err) => {
          clearTimeout(timer)
          rejectPromise(err)
        },
      )
    })
  }

  function drainQueue() {
    if (closed) return
    for (const worker of workers) {
      if (worker.busy) continue
      const task = queue.shift()
      if (!task) break
      worker.busy = true
      void executeOnWorker(worker, task)
    }
  }

  async function executeOnWorker(
    worker: WorkerState,
    task: QueuedTask<unknown>,
  ) {
    let needsRecreate = false
    try {
      if (worker.page.isClosed()) {
        await recreateWorker(worker)
      }
      const result = await withTimeout(task.run(worker.page))
      worker.renderCount++
      if (worker.renderCount >= recycleEvery) {
        needsRecreate = true
      }
      task.resolve(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (
        message.includes("タイムアウト") ||
        message.includes("Target closed") ||
        message.includes("crashed") ||
        worker.page.isClosed()
      ) {
        needsRecreate = true
      }
      task.reject(error)
    } finally {
      if (needsRecreate && !closed) {
        await recreateWorker(worker).catch(() => {})
      }
      worker.busy = false
      drainQueue()
    }
  }

  async function enqueue<T>(run: (page: Page) => Promise<T>): Promise<T> {
    await ensureInitialized()
    if (queue.length >= maxQueueLength) {
      throw new RendererError(
        "レンダリングキューが満杯です。少し待ってから再試行してください。",
      )
    }
    return new Promise<T>((resolvePromise, rejectPromise) => {
      queue.push({
        run: run as (page: Page) => Promise<unknown>,
        resolve: resolvePromise as (value: unknown) => void,
        reject: rejectPromise,
      })
      drainQueue()
    })
  }

  return {
    async render(job: ViewportRenderJob): Promise<ViewportRenderOutput> {
      return enqueue(async (page) => {
        return await page.evaluate(async (payload) => {
          if (!window.__MESH_PREVIEW__) {
            throw new Error("Viewport runtime is not initialized")
          }
          return await window.__MESH_PREVIEW__.render(payload)
        }, job)
      })
    },

    async inspect(job: ViewportInspectJob): Promise<InspectResult> {
      return enqueue(async (page) => {
        return await page.evaluate(async (payload) => {
          if (!window.__MESH_PREVIEW__) {
            throw new Error("Viewport runtime is not initialized")
          }
          return await window.__MESH_PREVIEW__.inspect(payload)
        }, job)
      })
    },

    health() {
      return {
        initialized: workers.length > 0,
        browserConnected: Boolean(browser?.isConnected()),
        workerCount: workers.length,
        busyWorkers: workers.filter((w) => w.busy).length,
        queueLength: queue.length,
      }
    },

    async close() {
      closed = true
      while (queue.length > 0) {
        const pending = queue.shift()
        pending?.reject(new RendererError("Renderer pool が停止しました。"))
      }
      await browserLaunchPromise?.catch(() => {})
      await initPromise?.catch(() => {})
      for (const w of workers) {
        await w.page.close().catch(() => {})
      }
      workers = []
      if (browser) {
        await browser.close().catch(() => {})
        browser = null
      }
    },
  }
}

export type RendererPool = ReturnType<typeof createRendererPool>
