import { createMcpHonoApp } from "@modelcontextprotocol/hono"
import {
  createMcpHandler,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  McpServer,
} from "@modelcontextprotocol/server"
import type { Context } from "hono"
import * as z from "zod/v4"
import type { LoadCatalog } from "./catalog"
import type { LoadBalance } from "./openrouter/balance"
import { generateBgm } from "./openrouter/bgm"
import { type Generate, OpenRouterError, type Post } from "./openrouter/client"
import { generateImage } from "./openrouter/image"
import { createSpeechGenerator } from "./openrouter/speech"
import {
  modelNameSchema,
  type SettingsStore,
  settingsPatchSchema,
} from "./settings"
import {
  BGM_PROMPT_MAX_LENGTH,
  IMAGE_QUALITIES,
  SPEECH_TEXT_MAX_LENGTH,
} from "./shared/contract"
import { registerTools } from "./tools"
import { formatGenerationText, reasonOf } from "./tools/runGeneration"

const playgroundRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("image"),
    model: modelNameSchema,
    prompt: z.string().trim().min(1),
    aspectRatio: z
      .string()
      .regex(/^\d+:\d+$/)
      .optional(),
    quality: z.enum(IMAGE_QUALITIES).optional(),
  }),
  z.object({
    kind: z.literal("speech"),
    model: modelNameSchema,
    text: z.string().trim().min(1).max(SPEECH_TEXT_MAX_LENGTH),
    voice: modelNameSchema.optional(),
  }),
  z.object({
    kind: z.literal("bgm"),
    model: modelNameSchema,
    prompt: z.string().trim().min(1).max(BGM_PROMPT_MAX_LENGTH),
  }),
])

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

  app.post("/api/playground/generate", async (c: Context) => {
    const parsed = playgroundRequestSchema.safeParse(c.get("parsedBody"))
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "入力が不正です" },
        400,
      )
    }
    const body = parsed.data
    const spec =
      body.kind === "image"
        ? {
            type: "image" as const,
            label: "画像",
            request: (post: Post) =>
              generateImage(post, {
                model: body.model,
                prompt: body.prompt,
                aspectRatio: body.aspectRatio,
                quality: body.quality,
              }),
          }
        : body.kind === "speech"
          ? {
              type: "audio" as const,
              label: "音声",
              request: (post: Post) =>
                generateSpeech(post, {
                  model: body.model,
                  text: body.text,
                  voice: body.voice,
                }),
            }
          : {
              type: "audio" as const,
              label: "BGM",
              request: (post: Post) =>
                generateBgm(post, {
                  model: body.model,
                  prompt: body.prompt,
                }),
            }
    try {
      const media = await generate(c.req.raw.signal, spec.request)
      return c.json({
        ok: true,
        text: formatGenerationText(spec.label, body.model, media),
        media: {
          type: spec.type,
          src: `data:${media.mimeType};base64,${media.data.toString("base64")}`,
        },
      })
    } catch (error) {
      if (c.req.raw.signal.aborted) return new Response(null, { status: 499 })
      return c.json({
        ok: false,
        text: `${spec.label}の生成に失敗しました: ${reasonOf(error)}`,
      })
    }
  })

  return app
}
