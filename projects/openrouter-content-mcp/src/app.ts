import { createMcpHonoApp } from "@modelcontextprotocol/hono"
import {
  createMcpHandler,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  McpServer,
} from "@modelcontextprotocol/server"
import type { Context } from "hono"
import type { Models } from "./config"
import type { Post } from "./openrouter/client"
import { createSpeechGenerator } from "./openrouter/speech"
import { registerTools } from "./tools"

type AppOptions = {
  post: Post
  models: Models
  allowedHosts?: string[]
  progressIntervalMs?: number
}

export function createApp({
  post,
  models,
  allowedHosts = [],
  progressIntervalMs = 5_000,
}: AppOptions) {
  const generateSpeech = createSpeechGenerator(post)

  const handler = createMcpHandler(
    () => {
      const server = new McpServer({
        name: "openrouter-content-mcp",
        version: "0.1.0",
      })
      registerTools(server, {
        post,
        generateSpeech,
        models,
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

  return app
}
