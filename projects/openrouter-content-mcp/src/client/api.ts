import type { SettingsPatch } from "../settings"
import type { Balance, Catalog, Settings } from "../shared/contract"

export const fetchSettings = () => request<Settings>("/api/settings")

export const fetchCatalog = () => request<Catalog>("/api/catalog")

export const fetchBalance = () => request<Balance>("/api/balance")

export const saveSettings = (patch: SettingsPatch) =>
  request<Settings>("/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  })

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init).catch(() => {
    throw new Error("サーバーに接続できませんでした")
  })
  if (response.status === 403) {
    throw new Error(
      `${location.hostname} からは操作できません。サーバーの ALLOWED_HOSTS に追加してください`,
    )
  }
  const body = await response.json().catch(() => undefined)
  if (!response.ok) {
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : `サーバーが HTTP ${response.status} を返しました`,
    )
  }
  return body
}
