import { setTimeout } from "node:timers/promises"
import { createMcpHonoApp } from "@modelcontextprotocol/hono"
import {
  createMcpHandler,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  McpServer,
} from "@modelcontextprotocol/server"
import type { Context } from "hono"
import { registerCalculateTool } from "./tools/calculate"
import { registerProcessStepsTool, type Wait } from "./tools/processSteps"

type AppOptions = {
  allowedHosts?: string[]
  wait?: Wait
}

const defaultWait: Wait = (ms, signal) => setTimeout(ms, undefined, { signal })

export function createApp({
  allowedHosts = [],
  wait = defaultWait,
}: AppOptions = {}) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({
      name: "mcp-sdk-v2-server",
      version: "0.1.0",
    })
    registerCalculateTool(server)
    registerProcessStepsTool(server, wait)
    return server
  })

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
