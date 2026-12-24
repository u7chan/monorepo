import type { CostUnit, Kind } from "../shared/contract"

export const KIND_LABELS: Record<Kind, string> = {
  image: "画像",
  speech: "読み上げ",
  bgm: "BGM",
}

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

const DAY_MS = 24 * 60 * 60 * 1000
const EXPIRY_WARNING_DAYS = 14

export function formatUsd(usd: number) {
  return usd.toLocaleString("en-US", { style: "currency", currency: "USD" })
}

export function describeExpiry(
  expiresAt: string | null,
  now: number,
): { date: string; note?: string; soon: boolean } {
  if (expiresAt === null) return { date: "期限なし", soon: false }

  const expires = new Date(expiresAt)
  const date = expires.toLocaleDateString("ja-JP", { dateStyle: "medium" })
  const rest = expires.getTime() - now
  if (rest <= 0) return { date, note: "期限切れ", soon: true }

  const days = Math.floor(rest / DAY_MS)
  return {
    date,
    note: days === 0 ? "残り 1 日未満" : `残り ${days} 日`,
    soon: rest <= EXPIRY_WARNING_DAYS * DAY_MS,
  }
}
