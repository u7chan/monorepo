import { createApp } from "./app"
import { createCatalogLoader } from "./catalog"
import page from "./client/index.html"
import { loadConfig } from "./config"
import { createBalanceLoader } from "./openrouter/balance"
import { createGenerate } from "./openrouter/client"
import { createSettingsStore } from "./settings"
import { staticRoutes } from "./staticRoutes"

const { host, port, allowedHosts, apiKey, dataDir, defaults } = loadConfig(
  process.env,
)

const server = Bun.serve({
  hostname: host,
  port,
  // 既定の 10 秒では、15 秒間隔の keep-alive が届く前に切断される
  idleTimeout: 60,
  routes: { "/": page, ...staticRoutes },
  fetch: createApp({
    generate: createGenerate({ apiKey }),
    settings: createSettingsStore(dataDir, defaults),
    loadCatalog: createCatalogLoader(),
    loadBalance: createBalanceLoader({ apiKey }),
    allowedHosts,
  }).fetch,
})

console.log(`MCP server listening on ${new URL("/mcp", server.url)}`)
console.log(`Settings page: ${server.url}`)

// コンテナの PID 1 ではシグナルの既定動作が働かず、登録しないと docker stop が強制終了まで待たされる
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await server.stop(true)
    process.exit(0)
  })
}
