import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import { createApp } from "../src/app"
import { createCatalogLoader } from "../src/catalog"
import { loadConfig } from "../src/config"
import { createBalanceLoader } from "../src/openrouter/balance"
import { createGenerate } from "../src/openrouter/client"
import { createSettingsStore } from "../src/settings"

export const apiKey = "test-key"

type Reply = (
  body: Record<string, unknown>,
  init: RequestInit,
) => Response | Promise<Response>

type SetupOptions = {
  env?: Record<string, string>
  timeoutMs?: number
  progressIntervalMs?: number
  mode?: "auto" | "legacy"
  balanceReply?: (path: string, init: RequestInit) => Response
}

export async function setup(
  cleanups: AsyncDisposableStack,
  reply: Reply,
  {
    env,
    timeoutMs,
    progressIntervalMs,
    mode = "auto",
    balanceReply = () => new Response(null, { status: 503 }),
  }: SetupOptions = {},
) {
  const requests: {
    url: string
    headers: Headers
    body: Record<string, unknown>
  }[] = []
  const { defaults } = loadConfig({ OPENROUTER_API_KEY: apiKey, ...env })
  const dataDir = await createDataDir(cleanups)
  const generate = createGenerate({
    apiKey,
    timeoutMs,
    fetch: async (url, init) => {
      const body = JSON.parse(String(init.body))
      requests.push({ url, headers: new Headers(init.headers), body })
      return reply(body, init)
    },
  })
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: createApp({
      generate,
      settings: createSettingsStore(dataDir, defaults),
      loadCatalog: createCatalogLoader({
        fetch: async () => new Response(null, { status: 503 }),
      }),
      loadBalance: createBalanceLoader({
        apiKey,
        fetch: async (url, init) => balanceReply(new URL(url).pathname, init),
      }),
      progressIntervalMs,
    }).fetch,
  })
  cleanups.defer(() => server.stop(true))

  const client = new Client(
    { name: "test-client", version: "0.0.0" },
    { versionNegotiation: { mode } },
  )
  const url = new URL("/mcp", server.url)
  await client.connect(new StreamableHTTPClientTransport(url))
  cleanups.defer(() => client.close())
  return { client, requests, url }
}

export async function createDataDir(cleanups: AsyncDisposableStack) {
  const dir = await mkdtemp(join(tmpdir(), "openrouter-content-mcp-"))
  cleanups.defer(() => rm(dir, { recursive: true }))
  return dir
}

export const imageReply = () =>
  Response.json({
    data: [{ b64_json: btoa("image-bytes"), media_type: "image/webp" }],
  })

export const errorReply = (status: number, message: string) =>
  Response.json({ error: { message } }, { status })

export const sse = (...events: unknown[]) =>
  new Response(
    [": keep-alive", ...events.map(toEvent)].map((e) => `${e}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  )

const toEvent = (event: unknown) =>
  `data: ${typeof event === "string" ? event : JSON.stringify(event)}`

export const audioFrame = (data: string) => ({
  choices: [{ delta: { audio: { data } }, finish_reason: null }],
})

export const stopFrame = { choices: [{ delta: {}, finish_reason: "stop" }] }
