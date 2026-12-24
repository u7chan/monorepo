import { createMcpHonoApp } from "@modelcontextprotocol/hono"
import {
  createMcpHandler,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  McpServer,
} from "@modelcontextprotocol/server"
import type { Context } from "hono"
import type { LoadCatalog } from "./catalog"
import type { LoadBalance } from "./openrouter/balance"
import { type Generate, OpenRouterError } from "./openrouter/client"
import { createSpeechGenerator } from "./openrouter/speech"
import { type SettingsStore, settingsPatchSchema } from "./settings"
import { registerTools } from "./tools"

type AppOptions = {
  generate: Generate
  settings: SettingsStore
  loadCatalog: LoadCatalog
  loadBalance: LoadBalance
  allowedHosts?: string[]
  progressIntervalMs?: number
}

export function createApp({
  generate,
  settings,
  loadCatalog,
  loadBalance,
  allowedHosts = [],
  progressIntervalMs = 5_000,
}: AppOptions) {
  const generateSpeech = createSpeechGenerator()

  const handler = createMcpHandler(
    () => {
      const server = new McpServer({
        name: "openrouter-content-mcp",
        version: "0.1.0",
      })
      registerTools(server, {
        generate,
        generateSpeech,
        loadBalance,
        settings: settings.current(),
        progressIntervalMs,
      })
      return server
    },
    // auto では進捗を要求しないクライアントへ完了まで何も返らず、応答開始の期限で切断されうる
    { responseMode: "sse" },
  )

  const app = createMcpHonoApp({
    allowedHosts: [...localhostAllowedHostnames(), ...allowedHosts],
    allowedOrigins: [...localhostAllowedOrigins(), ...allowedHosts],
  })

  // Context を省くと推論された型に parsedBody がなく、型エラーになる
  app.all("/mcp", (c: Context) =>
    handler.fetch(c.req.raw, { parsedBody: c.get("parsedBody") }),
  )

  app.get("/api/settings", (c) => c.json(settings.current()))

  app.patch("/api/settings", (c: Context) => {
    const patch = settingsPatchSchema.safeParse(c.get("parsedBody"))
    if (!patch.success) {
      return c.json({ error: patch.error.issues[0]?.message }, 400)
    }
    try {
      return c.json(settings.update(patch.data))
    } catch (error) {
      console.error(error)
      return c.json({ error: "設定をファイルに保存できませんでした" }, 500)
    }
  })

  app.get("/api/catalog", async (c) =>
    c.json(await loadCatalog(settings.current().costMasterUrl)),
  )

  app.get("/api/balance", async (c) => {
    try {
      return c.json(await loadBalance())
    } catch (error) {
      if (!(error instanceof OpenRouterError)) throw error
      return c.json({ error: error.message }, 502)
    }
  })

  return app
}
