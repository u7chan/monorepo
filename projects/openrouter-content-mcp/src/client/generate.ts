import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import type { IMAGE_QUALITIES, Kind } from "../shared/contract"

// 既定の 60 秒や、サーバーと同じ 180 秒では、打ち切りの理由が届く前に画面側が切断する
const TIMEOUT_MS = 200_000

export type GenerationInput = {
  text: string
  aspectRatio?: string
  quality?: (typeof IMAGE_QUALITIES)[number]
  voice?: string
}

export type GenerationResult = {
  ok: boolean
  text: string
  media?: { type: "image" | "audio"; src: string }
}

type Options = { signal: AbortSignal; url: URL }

export async function generate(
  kind: Kind,
  input: GenerationInput,
  { signal, url }: Options,
): Promise<GenerationResult> {
  const client = new Client(
    { name: "openrouter-content-mcp-playground", version: "0.1.0" },
    // 既定の legacy では、このサーバーが応じない GET も送り、生成のたびに 405 が出る
    { versionNegotiation: { mode: "auto" } },
  )
  try {
    await client.connect(new StreamableHTTPClientTransport(url), { signal })
    const { content, isError } = await client.callTool(toolCall(kind, input), {
      signal,
      timeout: TIMEOUT_MS,
    })
    const media = content.find(
      (item) => item.type === "image" || item.type === "audio",
    )
    return {
      ok: !isError,
      text: content
        .filter((item) => item.type === "text")
        .map(({ text }) => text)
        .join("\n"),
      media: media && {
        type: media.type,
        src: `data:${media.mimeType};base64,${media.data}`,
      },
    }
  } finally {
    await client.close()
  }
}

function toolCall(
  kind: Kind,
  { text, aspectRatio, quality, voice }: GenerationInput,
) {
  switch (kind) {
    case "image":
      return {
        name: "generate_image",
        arguments: { prompt: text, aspectRatio, quality },
      }
    case "speech":
      return { name: "generate_speech", arguments: { text, voice } }
    case "bgm":
      return { name: "generate_bgm", arguments: { prompt: text } }
  }
}
