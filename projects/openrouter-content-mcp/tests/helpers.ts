import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import { createApp } from "../src/app"
import { loadConfig } from "../src/config"
import { createGenerate } from "../src/openrouter/client"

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
}

export async function setup(
  cleanups: AsyncDisposableStack,
  reply: Reply,
  { env, timeoutMs, progressIntervalMs, mode = "auto" }: SetupOptions = {},
) {
  const requests: {
    url: string
    headers: Headers
    body: Record<string, unknown>
  }[] = []
  const { models } = loadConfig({ OPENROUTER_API_KEY: apiKey, ...env })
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
    fetch: createApp({ generate, models, progressIntervalMs }).fetch,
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
