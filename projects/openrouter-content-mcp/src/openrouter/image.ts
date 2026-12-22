import * as z from "zod/v4"
import {
  errorMessageOf,
  type Media,
  OpenRouterError,
  parseJson,
  type Post,
  readBytes,
} from "./client"

export type ImageRequest = {
  model: string
  prompt: string
  aspectRatio?: string
  quality?: string
}

const responseSchema = z.object({
  data: z
    .array(
      z.object({
        b64_json: z.string().min(1),
        media_type: z.string().optional(),
      }),
    )
    .min(1),
  media_type: z.string().optional(),
})

export async function generateImage(
  post: Post,
  { model, prompt, aspectRatio, quality }: ImageRequest,
  signal: AbortSignal,
): Promise<Media> {
  const response = await post(
    "/images",
    { model, prompt, n: 1, aspect_ratio: aspectRatio, quality },
    signal,
  )
  const body = parseJson((await readBytes(response)).toString("utf8"))
  const parsed = responseSchema.safeParse(body)
  const image = parsed.data?.data[0]
  if (!image) {
    throw new OpenRouterError(
      errorMessageOf(body) ?? "応答に画像が含まれていません",
    )
  }
  return {
    data: Buffer.from(image.b64_json, "base64"),
    mimeType: image.media_type ?? parsed.data?.media_type ?? "image/png",
  }
}
