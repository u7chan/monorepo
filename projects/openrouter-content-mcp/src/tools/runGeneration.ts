import type {
  CallToolResult,
  ServerContext,
} from "@modelcontextprotocol/server"
import {
  type Generate,
  type Media,
  OpenRouterError,
  type Post,
} from "../openrouter/client"

type Generation = {
  type: "image" | "audio"
  label: string
  model: string
  progressIntervalMs: number
  generate: Generate
  request: (post: Post) => Promise<Media>
}

export async function runGeneration(
  { mcpReq }: ServerContext,
  { type, label, model, progressIntervalMs, generate, request }: Generation,
): Promise<CallToolResult> {
  const progressToken = mcpReq._meta?.progressToken
  const startedAt = performance.now()
  let progress = 0

  const timer = setInterval(() => {
    if (progressToken === undefined) return
    progress += 1
    const seconds = Math.round((performance.now() - startedAt) / 1000)
    mcpReq
      .notify({
        method: "notifications/progress",
        params: {
          progressToken,
          progress,
          message: `${label}を生成中（${seconds} 秒経過）`,
        },
      })
      .catch(() => {})
  }, progressIntervalMs)

  try {
    const { data, mimeType } = await generate(mcpReq.signal, request)
    const size = Math.ceil(data.length / 1024)
    return {
      content: [
        {
          type: "text",
          text: `${label}を生成しました（${model} / ${mimeType} / ${size} KB）`,
        },
        { type, data: data.toString("base64"), mimeType },
      ],
    }
  } catch (error) {
    if (mcpReq.signal.aborted) throw error
    return {
      content: [
        {
          type: "text",
          text: `${label}の生成に失敗しました: ${reasonOf(error)}`,
        },
      ],
      isError: true,
    }
  } finally {
    clearInterval(timer)
  }
}

function reasonOf(error: unknown) {
  if (error instanceof OpenRouterError) return error.message
  if (error instanceof Error && error.name === "TimeoutError") {
    return "時間内に完了しませんでした（料金が発生している場合があります）"
  }
  console.error(error)
  return "OpenRouter と通信できませんでした"
}
