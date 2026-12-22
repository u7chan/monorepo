import type { CostUnit } from "../shared/contract"

const UNITS: Record<CostUnit, { suffix: string; scale: number }> = {
  image: { suffix: "/枚", scale: 1 },
  megapixel: { suffix: "/MP", scale: 1 },
  character: { suffix: "/1M 文字", scale: 1_000_000 },
  byte: { suffix: "/1M bytes", scale: 1_000_000 },
  token: { suffix: "/1M tok", scale: 1_000_000 },
  minute: { suffix: "/分", scale: 1 },
  request: { suffix: "/回", scale: 1 },
}

export function formatAmount(costUsd: number, unit: CostUnit) {
  return `$${Number((costUsd * UNITS[unit].scale).toFixed(6))}`
}

export function unitSuffix(unit: CostUnit) {
  return UNITS[unit].suffix
}
