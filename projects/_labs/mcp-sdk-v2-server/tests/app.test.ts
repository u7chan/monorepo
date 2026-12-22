import { afterEach, describe, expect, test } from "bun:test"
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import { createApp } from "../src/app"

let cleanups = new AsyncDisposableStack()

afterEach(async () => {
  const current = cleanups
  cleanups = new AsyncDisposableStack()
  await current.disposeAsync()
})

function serve(options?: Parameters<typeof createApp>[0]) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: createApp(options).fetch,
  })
  cleanups.defer(() => server.stop(true))
  return new URL("/mcp", server.url)
}

async function connect(url: URL, mode: "auto" | "legacy" = "auto") {
  const client = new Client(
    { name: "test-client", version: "0.0.0" },
    { versionNegotiation: { mode } },
  )
  await client.connect(new StreamableHTTPClientTransport(url))
  cleanups.defer(() => client.close())
  return client
}

const noWait = async () => {}

describe.each([
  ["auto", "2026-07-28"],
  ["legacy", "2025-11-25"],
] as const)("%s クライアント", (mode, protocolVersion) => {
  test(`${protocolVersion} で接続し、2 つのツールを列挙できる`, async () => {
    const client = await connect(serve(), mode)
    expect(client.getNegotiatedProtocolVersion()).toBe(protocolVersion)
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name)).toEqual([
      "calculate",
      "process_steps",
    ])
  })

  test("process_steps は進捗を順に通知してから結果を返す", async () => {
    const client = await connect(serve({ wait: noWait }), mode)
    const progress: number[] = []
    const result = await client.callTool(
      { name: "process_steps", arguments: { steps: 3 } },
      { onprogress: (update) => progress.push(update.progress) },
    )
    expect(progress).toEqual([1, 2, 3])
    expect(result.content).toEqual([
      { type: "text", text: "3 ステップの処理が完了" },
    ])
  })
})

describe("calculate", () => {
  test.each([
    ["add", "8"],
    ["subtract", "4"],
    ["multiply", "12"],
    ["divide", "3"],
  ])("6 と 2 の %s は %s", async (operation, expected) => {
    const client = await connect(serve())
    const result = await client.callTool({
      name: "calculate",
      arguments: { operation, a: 6, b: 2 },
    })
    expect(result.content).toEqual([{ type: "text", text: expected }])
  })

  test("0 除算はツールのエラーになる", async () => {
    const client = await connect(serve())
    const result = await client.callTool({
      name: "calculate",
      arguments: { operation: "divide", a: 1, b: 0 },
    })
    expect(result.isError).toBe(true)
  })
})

describe("process_steps", () => {
  test("進捗を要求しない呼び出しでも結果を返す", async () => {
    const client = await connect(serve({ wait: noWait }))
    const result = await client.callTool({
      name: "process_steps",
      arguments: { steps: 1 },
    })
    expect(result.isError).toBeFalsy()
  })

  test("クライアントが中断するとサーバー側の処理も止まる", async () => {
    const started = Promise.withResolvers<void>()
    const aborted = Promise.withResolvers<void>()
    const client = await connect(
      serve({
        wait: (_ms, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              aborted.resolve()
              reject(signal.reason)
            })
            started.resolve()
          }),
      }),
    )
    const controller = new AbortController()
    const call = client.callTool(
      { name: "process_steps", arguments: {} },
      { signal: controller.signal },
    )
    const rejected = expect(call).rejects.toThrow()
    await started.promise
    controller.abort()
    await rejected
    await aborted.promise
  })
})

describe("Host / Origin の検証", () => {
  const post = (url: URL, headers: Record<string, string>) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: "{}",
    })

  test("許可していない Host と Origin は 403", async () => {
    const url = serve()
    const badHost = await post(url, { host: "evil.example.com" })
    const badOrigin = await post(url, { origin: "https://evil.example.com" })
    expect([badHost.status, badOrigin.status]).toEqual([403, 403])
  })

  test("allowedHosts に加えた Host と Origin は通る", async () => {
    const response = await post(serve({ allowedHosts: ["mcp.example.com"] }), {
      host: "mcp.example.com",
      origin: "https://mcp.example.com",
    })
    expect(response.status).not.toBe(403)
  })
})
