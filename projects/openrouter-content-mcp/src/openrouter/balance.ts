import * as z from "zod/v4"
import type { Balance } from "../shared/contract"
import {
  BASE_URL,
  describeFailure,
  errorMessageOf,
  OpenRouterError,
  parseJson,
  readBytes,
  redact,
} from "./client"

const TIMEOUT_MS = 10_000

export type LoadBalance = () => Promise<Balance>

type LoaderOptions = {
  apiKey: string
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  timeoutMs?: number
}

const keySchema = z.object({
  data: z.object({
    limit: z.number().nullish(),
    limit_remaining: z.number().nullish(),
    usage_daily: z.number(),
    usage_monthly: z.number(),
    expires_at: z.string().nullish(),
  }),
})

const creditsSchema = z.object({
  data: z.object({ total_credits: z.number(), total_usage: z.number() }),
})

export function createBalanceLoader({
  apiKey,
  fetch: send = fetch,
  timeoutMs = TIMEOUT_MS,
}: LoaderOptions): LoadBalance {
  const get = async <T>(path: string, schema: z.ZodType<T>) => {
    try {
      const response = await send(`${BASE_URL}${path}`, {
        headers: { authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = (await readBytes(response)).toString("utf8")
      const body = parseJson(text)
      if (!response.ok) {
        throw new OpenRouterError(
          describeFailure(response.status, errorMessageOf(body) ?? text.trim()),
          response.status,
        )
      }
      const parsed = schema.safeParse(body)
      if (!parsed.success) {
        throw new OpenRouterError("OpenRouter の応答を読み取れませんでした")
      }
      return parsed.data
    } catch (error) {
      if (error instanceof OpenRouterError) throw redact(error, apiKey)
      throw new OpenRouterError(
        error instanceof Error && error.name === "TimeoutError"
          ? "OpenRouter から時間内に応答がありませんでした"
          : "OpenRouter と通信できませんでした",
      )
    }
  }

  // 公式には管理キー専用とされ、通常のキーでは取れないことがあるため、失敗しても全体は失敗させない
  const loadCredits = () =>
    get("/credits", creditsSchema).catch((error: OpenRouterError) => {
      if (error.status !== 403) console.error(error)
      return undefined
    })

  return async () => {
    const [{ data: key }, credits] = await Promise.all([
      get("/key", keySchema),
      loadCredits(),
    ])
    return {
      key: {
        limit: key.limit ?? null,
        limitRemaining: key.limit_remaining ?? null,
        usageDaily: key.usage_daily,
        usageMonthly: key.usage_monthly,
        expiresAt: key.expires_at ?? null,
      },
      ...(credits && {
        account: {
          remaining: credits.data.total_credits - credits.data.total_usage,
          totalCredits: credits.data.total_credits,
          totalUsage: credits.data.total_usage,
        },
      }),
    }
  }
}
