import * as z from "zod/v4"

const DEFAULT_SPEECH_MODEL = "google/gemini-3.8-flash-tts"
const DEFAULT_SPEECH_VOICE = "Zephyr"

const envSchema = z.object({
  OPENROUTER_API_KEY: z.string("OPENROUTER_API_KEY を設定してください").trim(),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  ALLOWED_HOSTS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((host) => host.trim())
        .filter((host) => host !== ""),
    ),
  IMAGE_MODEL: z.string().trim().default("openai/gpt-image-2.6-flare"),
  SPEECH_MODEL: z.string().trim().default(DEFAULT_SPEECH_MODEL),
  SPEECH_VOICE: z.string().trim().optional(),
  BGM_MODEL: z.string().trim().default("google/lyria-3-clip-preview"),
})

export function loadConfig(env: Record<string, string | undefined>) {
  const specified = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value?.trim()),
  )
  const parsed = envSchema.parse(specified)
  // 声の名前はモデルごとに違うため、別モデルに既定の声を送ると 400 になる
  const fallbackVoice =
    parsed.SPEECH_MODEL === DEFAULT_SPEECH_MODEL
      ? DEFAULT_SPEECH_VOICE
      : undefined
  return {
    host: parsed.HOST,
    port: parsed.PORT,
    allowedHosts: parsed.ALLOWED_HOSTS,
    apiKey: parsed.OPENROUTER_API_KEY,
    models: {
      image: parsed.IMAGE_MODEL,
      speech: parsed.SPEECH_MODEL,
      speechVoice: parsed.SPEECH_VOICE ?? fallbackVoice,
      bgm: parsed.BGM_MODEL,
    },
  }
}

export type Models = ReturnType<typeof loadConfig>["models"]
