import { resolve } from "node:path"

export type AppConfig = {
  host: string
  port: number
  allowedHosts: string[]
  apiToken?: string
  allowedAssetRoots: string[]
  maxAssetBytes: number
  maxStoreBytes: number
  maxBase64Bytes: number
  maxInlineVertices: number
  maxTriangles: number
  assetTtlMs: number
  sceneTtlMs: number
  maxRevisions: number
  renderConcurrency: number
  renderTimeoutMs: number
  renderRecycleEvery: number
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function parseCsv(value: string | undefined): string[] {
  if (!value) return []
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): AppConfig {
  const apiToken = env.API_TOKEN?.trim()
  return {
    host: env.HOST?.trim() || "127.0.0.1",
    port: parsePositiveInt(env.PORT, 3000),
    allowedHosts: parseCsv(env.ALLOWED_HOSTS),
    apiToken: apiToken && apiToken.length > 0 ? apiToken : undefined,
    allowedAssetRoots: parseCsv(env.ALLOWED_ASSET_ROOTS).map((p) => resolve(p)),
    maxAssetBytes: parsePositiveInt(env.MAX_ASSET_BYTES, 20 * 1024 * 1024),
    maxStoreBytes: parsePositiveInt(env.MAX_STORE_BYTES, 512 * 1024 * 1024),
    maxBase64Bytes: parsePositiveInt(env.MAX_BASE64_BYTES, 2 * 1024 * 1024),
    maxInlineVertices: parsePositiveInt(env.MAX_INLINE_VERTICES, 20_000),
    maxTriangles: parsePositiveInt(env.MAX_TRIANGLES, 500_000),
    assetTtlMs: parsePositiveInt(env.ASSET_TTL_MS, 30 * 60 * 1000),
    sceneTtlMs: parsePositiveInt(env.SCENE_TTL_MS, 30 * 60 * 1000),
    maxRevisions: parsePositiveInt(env.MAX_REVISIONS, 10),
    renderConcurrency: parsePositiveInt(env.RENDER_CONCURRENCY, 1),
    renderTimeoutMs: parsePositiveInt(env.RENDER_TIMEOUT_MS, 15_000),
    renderRecycleEvery: parsePositiveInt(env.RENDER_RECYCLE_EVERY, 500),
  }
}
