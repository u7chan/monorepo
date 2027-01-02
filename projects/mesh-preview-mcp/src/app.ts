import { timingSafeEqual } from "node:crypto"
import {
  createMcpHonoApp,
  hostHeaderValidation,
  originValidation,
} from "@modelcontextprotocol/hono"
import {
  createMcpHandler,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  McpServer,
} from "@modelcontextprotocol/server"
import { type Context, Hono } from "hono"
import type { AppConfig } from "./config"
import type { RendererPool } from "./renderer/pool"
import type { ModelFormat } from "./shared/types"
import { type AssetStore, AssetStoreError } from "./store/assetStore"
import type { SceneStore } from "./store/sceneStore"
import { registerTools } from "./tools"

export type CreateAppOptions = {
  config: AppConfig
  assetStore: AssetStore
  sceneStore: SceneStore
  renderer: RendererPool
}

const VALID_FORMATS = new Set<ModelFormat>(["glb", "gltf", "obj", "stl"])
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024

function parseFormat(raw: string | undefined): ModelFormat | undefined {
  if (!raw) return undefined
  const lower = raw.trim().toLowerCase()
  return VALID_FORMATS.has(lower as ModelFormat)
    ? (lower as ModelFormat)
    : undefined
}

function isTokenValid(expected: string, header: string | undefined): boolean {
  if (!header) return false
  const prefix = "Bearer "
  if (!header.startsWith(prefix)) return false
  const actual = header.slice(prefix.length)
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

async function readBodyWithLimit(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!request.body) {
    return new Uint8Array(0)
  }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new AssetStoreError(
          `リクエストサイズ (${total} bytes 超) が上限 (${maxBytes} bytes) を超えています。`,
          413,
        )
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return combined
}

export function createApp({
  config,
  assetStore,
  sceneStore,
  renderer,
}: CreateAppOptions) {
  const allowedHosts = [...localhostAllowedHostnames(), ...config.allowedHosts]
  const allowedOrigins = [...localhostAllowedOrigins(), ...config.allowedHosts]

  const handler = createMcpHandler(
    () => {
      const server = new McpServer({
        name: "mesh-preview-mcp",
        version: "0.1.0",
      })
      registerTools(server, {
        sceneStore,
        renderer,
        maxTriangles: config.maxTriangles,
      })
      return server
    },
    // auto では応答開始まで長時間無通信になり得るため SSE で接続を維持する
    { responseMode: "sse" },
  )

  // createMcpHonoApp の JSON パーサ (4 MiB 上限) が /api/assets の大きい .gltf を拒否しないよう /mcp 専用に分離する
  const mcpApp = createMcpHonoApp({
    allowedHosts,
    allowedOrigins,
  })
  // Context を省くと推論された型に parsedBody がなく、型エラーになる
  mcpApp.all("/", (c: Context) =>
    handler.fetch(c.req.raw, { parsedBody: c.get("parsedBody") }),
  )

  const app = new Hono()
  app.use("*", hostHeaderValidation(allowedHosts))
  app.use("*", originValidation(allowedOrigins))

  if (config.apiToken) {
    const token = config.apiToken
    app.use("/mcp", async (c, next) => {
      if (!isTokenValid(token, c.req.header("authorization"))) {
        return c.json({ error: "Unauthorized" }, 401)
      }
      await next()
    })
    app.use("/api/*", async (c, next) => {
      if (!isTokenValid(token, c.req.header("authorization"))) {
        return c.json({ error: "Unauthorized" }, 401)
      }
      await next()
    })
  }

  app.get("/healthz", (c) =>
    c.json({
      ok: true,
      renderer: renderer.health(),
      assets: assetStore.stats(),
      scenes: sceneStore.stats(),
    }),
  )

  app.route("/mcp", mcpApp)

  app.post("/api/assets", async (c) => {
    try {
      const contentType = c.req.header("content-type") ?? ""
      const isMultipart = contentType.includes("multipart/form-data")
      const contentLengthHeader = c.req.header("content-length")
      if (contentLengthHeader) {
        const contentLength = Number.parseInt(contentLengthHeader, 10)
        const limit = isMultipart
          ? config.maxAssetBytes + MULTIPART_OVERHEAD_BYTES
          : config.maxAssetBytes
        if (Number.isFinite(contentLength) && contentLength > limit) {
          throw new AssetStoreError(
            `ファイルサイズ (${contentLength} bytes) が上限 (${config.maxAssetBytes} bytes) を超えています。`,
            413,
          )
        }
      }

      let bytes: Uint8Array
      let filename =
        c.req.header("x-filename") ?? c.req.query("filename") ?? undefined
      let format = parseFormat(c.req.query("format"))

      if (isMultipart) {
        const form = await c.req.formData()
        const file = form.get("file")
        if (!(file instanceof File)) {
          return c.json(
            { error: 'multipart/form-data に "file" フィールドが必要です。' },
            400,
          )
        }
        if (file.size > config.maxAssetBytes) {
          throw new AssetStoreError(
            `ファイルサイズ (${file.size} bytes) が上限 (${config.maxAssetBytes} bytes) を超えています。`,
            413,
          )
        }
        bytes = new Uint8Array(await file.arrayBuffer())
        if (!filename && file.name) filename = file.name
        const formFormat = form.get("format")
        if (!format && typeof formFormat === "string") {
          format = parseFormat(formFormat)
        }
      } else {
        bytes = await readBodyWithLimit(c.req.raw, config.maxAssetBytes)
      }

      const stored = assetStore.put(bytes, { filename, format })
      return c.json(
        {
          assetId: stored.assetId,
          format: stored.format,
          filename: stored.filename,
          bytes: stored.size,
          expiresAt: new Date(stored.expiresAt).toISOString(),
        },
        201,
      )
    } catch (error) {
      if (error instanceof AssetStoreError) {
        return c.json({ error: error.message }, error.statusCode as 400 | 413)
      }
      console.error(error)
      return c.json({ error: "アセットの登録に失敗しました。" }, 500)
    }
  })

  app.delete("/api/assets/:assetId", (c) => {
    const deleted = assetStore.delete(c.req.param("assetId"))
    if (!deleted) {
      return c.json({ error: "指定された assetId は見つかりません。" }, 404)
    }
    return c.json({ deleted: true })
  })

  return app
}
