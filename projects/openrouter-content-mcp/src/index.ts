import { createApp } from "./app"
import { loadConfig } from "./config"
import { createGenerate } from "./openrouter/client"

const { host, port, allowedHosts, apiKey, models } = loadConfig(process.env)

const server = Bun.serve({
  hostname: host,
  port,
  // 既定の 10 秒では、15 秒間隔の keep-alive が届く前に切断される
  idleTimeout: 60,
  fetch: createApp({
    generate: createGenerate({ apiKey }),
    models,
    allowedHosts,
  }).fetch,
})

console.log(`MCP server listening on ${new URL("/mcp", server.url)}`)

// コンテナの PID 1 ではシグナルの既定動作が働かず、登録しないと docker stop が強制終了まで待たされる
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await server.stop(true)
    process.exit(0)
  })
}
