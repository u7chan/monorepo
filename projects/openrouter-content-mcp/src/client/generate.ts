import type { IMAGE_QUALITIES, Kind } from "../shared/contract"

// サーバーの 180 秒より長く待ち、打ち切りの理由が届く前に画面側が切断しないようにする
const TIMEOUT_MS = 200_000

export type GenerationInput = {
  model: string
  text: string
  aspectRatio?: string
  quality?: (typeof IMAGE_QUALITIES)[number]
  voice?: string
}

export type GenerationResult = {
  ok: boolean
  text: string
  media?: { type: "image" | "audio"; src: string }
}

type Options = { signal: AbortSignal; url: URL }

export async function generate(
  kind: Kind,
  input: GenerationInput,
  { signal, url }: Options,
): Promise<GenerationResult> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestBody(kind, input)),
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  })
  if (response.status === 403) {
    return {
      ok: false,
      text: `${url.hostname} からは操作できません。サーバーの ALLOWED_HOSTS に追加してください`,
    }
  }
  const body = await response.json().catch(() => undefined)
  if (!response.ok) {
    return {
      ok: false,
      text:
        typeof body?.error === "string"
          ? body.error
          : `サーバーが HTTP ${response.status} を返しました`,
    }
  }
  return body
}

function requestBody(
  kind: Kind,
  { model, text, aspectRatio, quality, voice }: GenerationInput,
) {
  switch (kind) {
    case "image":
      return { kind, model, prompt: text, aspectRatio, quality }
    case "speech":
      return { kind, model, text, voice }
    case "bgm":
      return { kind, model, prompt: text }
  }
}
