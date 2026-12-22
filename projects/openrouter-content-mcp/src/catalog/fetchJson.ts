import { parseJson, readBytes } from "../openrouter/client"

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

export class CatalogError extends Error {}

export async function fetchJson(send: Fetch, url: string, timeoutMs: number) {
  const response = await send(url, {
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    throw new CatalogError(`HTTP ${response.status} が返りました`)
  }
  return parseJson((await readBytes(response)).toString("utf8"))
}

export function reasonOf(error: unknown) {
  if (error instanceof CatalogError) return error.message
  if (error instanceof Error && error.name === "TimeoutError") {
    return "時間内に応答がありませんでした"
  }
  return "接続できませんでした"
}
