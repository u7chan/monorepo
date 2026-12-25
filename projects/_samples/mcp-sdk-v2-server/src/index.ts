import { createApp } from "./app"
import { loadConfig } from "./config"

const { host, port, allowedHosts } = loadConfig(process.env)

const server = Bun.serve({
  hostname: host,
  port,
  // 既定の 10 秒では、進捗を要求しない長時間のツール呼び出しが途中で切断される
  idleTimeout: 60,
  fetch: createApp({ allowedHosts }).fetch,
})

console.log(`MCP server listening on ${new URL("/mcp", server.url)}`)

// コンテナの PID 1 ではシグナルの既定動作が働かず、登録しないと docker stop が強制終了まで待たされる
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await server.stop(true)
    process.exit(0)
  })
}
