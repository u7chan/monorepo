export const KINDS = ["image", "speech", "bgm"] as const
export type Kind = (typeof KINDS)[number]

// 結果は base64 で返す。長文を無圧縮の WAV にすると、Claude Code が受け取れる 16 MiB を超える
export const SPEECH_TEXT_MAX_LENGTH = 1_200
export const BGM_PROMPT_MAX_LENGTH = 1_000

export const IMAGE_QUALITIES = ["low", "medium", "high"] as const

export const COST_UNITS = [
  "image",
  "megapixel",
  "character",
  "byte",
  "token",
  "minute",
  "request",
] as const
export type CostUnit = (typeof COST_UNITS)[number]

export type Settings = {
  image: string
  speech: { model: string; voice?: string }
  bgm: string
  costMasterUrl: string
}

export type Price = {
  unit: CostUnit
  side: "input" | "output"
  variant: string
  costUsd: number
}

export type CatalogModel = {
  id: string
  name: string
  voices: string[]
  prices: Price[]
  hidden: boolean
}

export type Catalog = {
  models: Record<Kind, CatalogModel[]>
  costFetchedAt?: number
  errors: Partial<Record<Kind | "cost", string>>
}

export type Balance = {
  key: {
    limit: number | null
    limitRemaining: number | null
    usageDaily: number
    usageMonthly: number
    expiresAt: string | null
  }
  account?: { remaining: number; totalCredits: number; totalUsage: number }
}
