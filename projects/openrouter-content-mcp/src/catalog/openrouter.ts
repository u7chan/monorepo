import * as z from "zod/v4"
import type { CatalogModel, Kind } from "../shared/contract"
import { CatalogError, type Fetch, fetchJson } from "./fetchJson"

const BASE_URL = "https://openrouter.ai/api/v1"

const LIST_URLS: Record<Kind, string> = {
  // /models?output_modalities=image には、即時に返らない :batch や中継用の auto が混ざる
  image: `${BASE_URL}/images/models`,
  speech: `${BASE_URL}/models?output_modalities=speech`,
  bgm: `${BASE_URL}/models?output_modalities=audio`,
}

const listSchema = z.object({ data: z.array(z.unknown()) })

const modelSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  architecture: z.object({ input_modalities: z.array(z.string()) }),
  supported_voices: z.array(z.string()).nullish(),
  pricing: z.object({ request: z.coerce.number().optional() }).optional(),
})

export async function fetchModels(
  send: Fetch,
  kind: Kind,
  timeoutMs: number,
): Promise<CatalogModel[]> {
  const list = listSchema.safeParse(
    await fetchJson(send, LIST_URLS[kind], timeoutMs),
  )
  const models = (list.data?.data ?? []).flatMap((row) => {
    const model = modelSchema.safeParse(row).data
    if (!model?.architecture.input_modalities.includes("text")) return []

    const songPrice = kind === "bgm" ? model.pricing?.request : undefined
    // 音声を出すモデルには会話用もあり、曲を作るものだけが 1 回ごとの料金を持つ
    if (kind === "bgm" && !songPrice) return []

    return {
      id: model.id,
      name: model.name || model.id,
      voices: model.supported_voices ?? [],
      prices: songPrice
        ? [
            {
              unit: "request" as const,
              side: "output" as const,
              variant: "",
              costUsd: songPrice,
            },
          ]
        : [],
      hidden: false,
    }
  })
  if (models.length === 0) {
    throw new CatalogError("OpenRouter の応答を読み取れませんでした")
  }
  return models
}
