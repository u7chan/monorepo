import * as z from "zod/v4"
import { COST_UNITS, type Price } from "../shared/contract"
import { CatalogError, type Fetch, fetchJson } from "./fetchJson"

const payloadSchema = z.object({
  fetchedAt: z.number(),
  models: z.array(z.unknown()),
})

const rowSchema = z.object({
  provider: z.literal("openrouter"),
  modelId: z.string().min(1),
  billable: z.enum(["output_image", "input_text", "output_audio"]),
  unit: z.enum(COST_UNITS),
  variant: z.string().default(""),
  costUsd: z.number().nonnegative(),
  currency: z.literal("USD"),
  enabled: z.boolean(),
})

export type Cost = { prices: Price[]; hidden: boolean }

export async function fetchCosts(send: Fetch, url: string, timeoutMs: number) {
  const payload = payloadSchema.safeParse(await fetchJson(send, url, timeoutMs))
  const rows = (payload.data?.models ?? []).flatMap(
    (row) => rowSchema.safeParse(row).data ?? [],
  )
  if (!payload.success || rows.length === 0) {
    throw new CatalogError(
      "cost-master の応答として読み取れません。/api/models まで含めた URL か確認してください",
    )
  }

  const costs = new Map<string, Cost>()
  for (const { modelId, billable, unit, variant, costUsd, enabled } of rows) {
    const cost = costs.get(modelId) ?? { prices: [], hidden: false }
    const side = billable === "input_text" ? "input" : "output"
    cost.prices.push({ unit, side, variant, costUsd })
    cost.hidden ||= !enabled
    costs.set(modelId, cost)
  }
  return { fetchedAt: payload.data.fetchedAt, costs }
}
