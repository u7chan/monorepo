import { createApp } from "./app"
import { loadConfig } from "./config"
import { createRendererPool } from "./renderer/pool"
import { createAssetStore } from "./store/assetStore"
import { createSceneStore } from "./store/sceneStore"

const config = loadConfig(process.env)

const assetStore = createAssetStore({
  maxAssetBytes: config.maxAssetBytes,
  maxStoreBytes: config.maxStoreBytes,
  ttlMs: config.assetTtlMs,
})

const sceneStore = createSceneStore({
  assetStore,
  allowedAssetRoots: config.allowedAssetRoots,
  maxAssetBytes: config.maxAssetBytes,
  maxBase64Bytes: config.maxBase64Bytes,
  maxInlineVertices: config.maxInlineVertices,
  maxRevisions: config.maxRevisions,
  ttlMs: config.sceneTtlMs,
})

const renderer = createRendererPool({
  concurrency: config.renderConcurrency,
  timeoutMs: config.renderTimeoutMs,
  recycleEvery: config.renderRecycleEvery,
})

const app = createApp({ config, assetStore, sceneStore, renderer })

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  // 既定の 10 秒では、SSE keep-alive 間隔より先に切断され得る
  idleTimeout: 60,
  fetch: app.fetch,
})

console.log(`mesh-preview-mcp listening on ${new URL("/mcp", server.url)}`)
console.log(`Asset upload API: ${new URL("/api/assets", server.url)}`)

// コンテナの PID 1 ではシグナルの既定動作が働かず、登録しないと docker stop が強制終了まで待たされる
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await renderer.close()
    await server.stop(true)
    process.exit(0)
  })
}
