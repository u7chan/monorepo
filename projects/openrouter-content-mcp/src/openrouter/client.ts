const BASE_URL = "https://openrouter.ai/api/v1"
const TIMEOUT_MS = 180_000
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024
const MAX_DETAIL_LENGTH = 500

export type Media = { data: Buffer; mimeType: string }

export type Post = (
  path: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<Response>

type ClientOptions = {
  apiKey: string
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  timeoutMs?: number
}

export class OpenRouterError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly detail?: string,
  ) {
    super(message)
    this.name = "OpenRouterError"
  }
}

export function createPost({
  apiKey,
  fetch: send = fetch,
  timeoutMs = TIMEOUT_MS,
}: ClientOptions): Post {
  return async (path, body, signal) => {
    const response = await send(`${BASE_URL}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    })
    if (response.ok) return response

    const text = (await readBytes(response)).toString("utf8")
    const detail = (errorMessageOf(parseJson(text)) ?? text)
      .replaceAll(apiKey, "***")
      .trim()
      .slice(0, MAX_DETAIL_LENGTH)
    throw new OpenRouterError(
      describeFailure(response.status, detail),
      response.status,
      detail,
    )
  }
}

function describeFailure(status: number, detail: string) {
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
  const error = (body as { error?: { message?: unknown } } | undefined)?.error
  return typeof error?.message === "string" ? error.message : undefined
}
