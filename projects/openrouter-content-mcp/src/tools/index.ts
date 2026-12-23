import type { McpServer } from "@modelcontextprotocol/server"
import * as z from "zod/v4"
import { generateBgm } from "../openrouter/bgm"
import type { Generate } from "../openrouter/client"
import { generateImage } from "../openrouter/image"
import type { createSpeechGenerator } from "../openrouter/speech"
import {
  BGM_PROMPT_MAX_LENGTH,
  IMAGE_QUALITIES,
  type Settings,
  SPEECH_TEXT_MAX_LENGTH,
} from "../shared/contract"
import { runGeneration } from "./runGeneration"

type ToolOptions = {
  generate: Generate
  generateSpeech: ReturnType<typeof createSpeechGenerator>
  settings: Settings
  progressIntervalMs: number
}

export function registerTools(
  server: McpServer,
  { generate, generateSpeech, settings, progressIntervalMs }: ToolOptions,
) {
  server.registerTool(
    "generate_image",
    {
      description:
        "プロンプトから画像を 1 枚生成して返す（非同期ツール・呼び出しごとに課金）",
      inputSchema: z.object({
        prompt: z.string().trim().min(1).describe("生成する画像の説明"),
        aspectRatio: z
          .string()
          .regex(/^\d+:\d+$/)
          .optional()
          .describe("縦横比（例: 1:1, 16:9, 9:16）。対応値はモデルによる"),
        quality: z
          .enum(IMAGE_QUALITIES)
          .optional()
          .describe("品質。高いほど遅く高額。対応の有無はモデルによる"),
      }),
    },
    (input, ctx) =>
      runGeneration(ctx, {
        type: "image",
        label: "画像",
        model: settings.image,
        progressIntervalMs,
        generate,
        request: (post) =>
          generateImage(post, { model: settings.image, ...input }),
      }),
  )

  server.registerTool(
    "generate_speech",
    {
      description:
        "文章を読み上げた音声（TTS）を生成して返す（非同期ツール・呼び出しごとに課金）",
      inputSchema: z.object({
        text: z
          .string()
          .trim()
          .min(1)
          .max(SPEECH_TEXT_MAX_LENGTH)
          .describe(
            "読み上げる文章。一字一句そのまま読まれるため、演技指示は書かない。長文は分割して呼ぶ",
          ),
        voice: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            `話者名。使える名前はモデルによる（既定: ${settings.speech.voice ?? "モデルの既定"}）`,
          ),
      }),
    },
    ({ text, voice = settings.speech.voice }, ctx) =>
      runGeneration(ctx, {
        type: "audio",
        label: "音声",
        model: settings.speech.model,
        progressIntervalMs,
        generate,
        request: (post) =>
          generateSpeech(post, { model: settings.speech.model, text, voice }),
      }),
  )

  server.registerTool(
    "generate_bgm",
    {
      description:
        "ボーカルなしの BGM を生成して MP3 で返す（非同期ツール・呼び出しごとに課金）",
      inputSchema: z.object({
        prompt: z
          .string()
          .trim()
          .min(1)
          .max(BGM_PROMPT_MAX_LENGTH)
          .describe("曲の説明（ジャンル、雰囲気、楽器、テンポなど）"),
      }),
    },
    ({ prompt }, ctx) =>
      runGeneration(ctx, {
        type: "audio",
        label: "BGM",
        model: settings.bgm,
        progressIntervalMs,
        generate,
        request: (post) => generateBgm(post, { model: settings.bgm, prompt }),
      }),
  )
}
