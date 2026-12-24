export const BASE_URL = "https://openrouter.ai/api/v1"
const TIMEOUT_MS = 180_000
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024
const MAX_MESSAGE_LENGTH = 500

export type Media = { data: Buffer; mimeType: string }

export type Post = (
  path: string,
  body: Record<string, unknown>,
) => Promise<Response>

export type Generate = (
  signal: AbortSignal,
  request: (post: Post) => Promise<Media>,
) => Promise<Media>

type ClientOptions = {
  apiKey: string
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  timeoutMs?: number
}

export class OpenRouterError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = "OpenRouterError"
  }
}

export function createGenerate({
  apiKey,
  fetch: send = fetch,
  timeoutMs = TIMEOUT_MS,
}: ClientOptions): Generate {
  return async (clientSignal, request) => {
    const signal = AbortSignal.any([
      clientSignal,
      AbortSignal.timeout(timeoutMs),
    ])
    const post: Post = async (path, body) => {
      const response = await send(`${BASE_URL}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal,
      })
      if (response.ok) return response

      const text = (await readBytes(response)).toString("utf8")
      const detail = errorMessageOf(parseJson(text)) ?? text.trim()
      throw new OpenRouterError(
        describeFailure(response.status, detail),
        response.status,
      )
    }

    try {
      return await request(post)
    } catch (error) {
      if (!(error instanceof OpenRouterError)) throw error
      throw redact(error, apiKey)
    }
  }
}

export function redact(error: OpenRouterError, apiKey: string) {
  return new OpenRouterError(
    error.message.replaceAll(apiKey, "***").slice(0, MAX_MESSAGE_LENGTH),
    error.status,
  )
}

export function describeFailure(status: number, detail: string) {
  if (status === 401) return "OpenRouter の API キーが無効です"
  if (status === 402) return "OpenRouter の残高が不足しています"
  const summary =
    status === 429
      ? "OpenRouter のレート制限に達しました"
      : `OpenRouter がエラーを返しました（HTTP ${status}）`
  return detail === "" ? summary : `${summary}: ${detail}`
}

export async function* readChunks(response: Response) {
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_RESPONSE_BYTES) {
      throw new OpenRouterError("OpenRouter の応答が大きすぎます")
    }
    yield chunk
  }
}

export async function readBytes(response: Response) {
  return Buffer.concat(await Array.fromAsync(readChunks(response)))
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function errorMessageOf(body: unknown) {
  const error = (body as { error?: unknown } | null | undefined)?.error
  if (typeof error === "string") return error
  const message = (error as { message?: unknown } | null | undefined)?.message
  return typeof message === "string" ? message : undefined
}
