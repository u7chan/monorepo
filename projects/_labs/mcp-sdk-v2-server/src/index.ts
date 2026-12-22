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
