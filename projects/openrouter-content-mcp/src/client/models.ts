import {
  type CatalogModel,
  COST_UNITS,
  type CostUnit,
  KINDS,
  type Kind,
  type Price,
  type Settings,
} from "../shared/contract"

export type Models = Pick<Settings, Kind>

export type Sort = "cost" | "name"

export type PriceSummary = {
  unit: CostUnit
  side: Price["side"]
  minUsd: number
  maxUsd: number
  input?: Price
}

export type Entry = { model: CatalogModel; price?: PriceSummary }

export type Section = { group: CostUnit | "unknown" | "name"; entries: Entry[] }

export function summarizePrices(prices: Price[]): PriceSummary | undefined {
  const outputs = prices.filter(({ side }) => side === "output")
  const basis = outputs.length > 0 ? outputs : prices
  const unit = COST_UNITS.find((unit) =>
    basis.some((price) => price.unit === unit),
  )
  if (unit === undefined) return undefined

  const candidates = basis.filter((price) => price.unit === unit)
  // style_references などの加算オプションは単独では買えず、最安に選ぶと実際より安く見える
  const standalone = candidates.filter(
    ({ variant }) => variant === "" || /^(?:.+_)?\d/.test(variant),
  )
  const costs = (standalone.length > 0 ? standalone : candidates).map(
    ({ costUsd }) => costUsd,
  )
  const inputs = prices.filter(({ side }) => side === "input")
  return {
    unit,
    side: outputs.length > 0 ? "output" : "input",
    minUsd: Math.min(...costs),
    maxUsd: Math.max(...costs),
    input:
      outputs.length > 0
        ? (inputs.find((price) => price.unit === unit) ?? inputs[0])
        : undefined,
  }
}

type ListOptions = { sort: Sort; query: string; selected: string }

export function buildSections(
  models: CatalogModel[],
  { sort, query, selected }: ListOptions,
): Section[] {
  const keyword = query.trim().toLowerCase()
  const entries = models
    .filter(({ hidden, id }) => !hidden || id === selected)
    .filter(({ id, name }) => `${id}\n${name}`.toLowerCase().includes(keyword))
    .map((model): Entry => ({ model, price: summarizePrices(model.prices) }))
    .sort(sort === "cost" ? compareByCost : compareByName)

  const sections: Section[] =
    sort === "name"
      ? [{ group: "name", entries }]
      : [...COST_UNITS, "unknown" as const].map((group) => ({
          group,
          entries: entries.filter(
            ({ price }) => (price?.unit ?? "unknown") === group,
          ),
        }))
  return sections.filter(({ entries }) => entries.length > 0)
}

function compareByName(a: Entry, b: Entry) {
  return a.model.name.localeCompare(b.model.name, "en")
}

function compareByCost(a: Entry, b: Entry) {
  if (!a.price || !b.price) {
    return Number(!a.price) - Number(!b.price) || compareByName(a, b)
  }
  // 入力の単価しかないモデルは、出力の単価と比べられない
  if (a.price.side !== b.price.side) return a.price.side === "output" ? -1 : 1
  return (
    a.price.minUsd - b.price.minUsd ||
    a.price.maxUsd - b.price.maxUsd ||
    compareByName(a, b)
  )
}

export function nextDraft(
  saved: Models,
  draft: Partial<Models>,
  patch: Partial<Models>,
): Partial<Models> {
  const next = { ...saved, ...draft, ...patch }
  // 差のない種類まで送ると、環境変数の値が画面で保存した値として固定される
  const changed = KINDS.filter((kind) => !isSame(saved[kind], next[kind]))
  return Object.fromEntries(changed.map((kind) => [kind, next[kind]]))
}

function isSame(a: Models[Kind], b: Models[Kind]) {
  if (typeof a === "string" || typeof b === "string") return a === b
  return a.model === b.model && a.voice === b.voice
}

export function speechFor(
  model: CatalogModel,
  currentVoice: string | undefined,
) {
  const voice =
    currentVoice !== undefined && model.voices.includes(currentVoice)
      ? currentVoice
      : model.voices[0]
  return { model: model.id, voice }
}
