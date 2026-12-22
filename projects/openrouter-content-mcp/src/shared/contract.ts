export const KINDS = ["image", "speech", "bgm"] as const
export type Kind = (typeof KINDS)[number]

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
