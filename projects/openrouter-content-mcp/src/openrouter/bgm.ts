import * as z from "zod/v4"
import {
  errorMessageOf,
  type Media,
  OpenRouterError,
  parseJson,
  type Post,
  readChunks,
} from "./client"

export type BgmRequest = { model: string; prompt: string }

const frameSchema = z.object({
  choices: z.array(
    z.object({
      delta: z
        .object({ audio: z.object({ data: z.string().nullish() }).nullish() })
        .nullish(),
      finish_reason: z.string().nullish(),
    }),
  ),
})

export async function generateBgm(
  post: Post,
  { model, prompt }: BgmRequest,
): Promise<Media> {
  const response = await post("/chat/completions", {
    model,
    messages: [
      { role: "user", content: `${prompt}\n\nInstrumental only, no vocals.` },
    ],
    modalities: ["text", "audio"],
    audio: { format: "mp3" },
    stream: true,
  })

  const audio: Buffer[] = []
  let undecoded = ""
  let finishReason: string | undefined

  for await (const data of readEventData(response)) {
    if (data === "[DONE]") break
    const body = parseJson(data)
    const failure = errorMessageOf(body)
    if (failure !== undefined) throw new OpenRouterError(failure)
    const frame = frameSchema.safeParse(body)
    if (!frame.success) {
      throw new OpenRouterError("BGM の応答を読み取れませんでした")
    }
    const choice = frame.data.choices[0]
    finishReason = choice?.finish_reason ?? finishReason

    undecoded += choice?.delta?.audio?.data ?? ""
    const decodable = undecoded.length - (undecoded.length % 4)
    audio.push(Buffer.from(undecoded.slice(0, decodable), "base64"))
    undecoded = undecoded.slice(decodable)
  }

  const data = Buffer.concat(audio)
  if (finishReason !== "stop" || undecoded !== "") {
    throw new OpenRouterError(
      `BGM の生成が途中で終了しました（${finishReason ?? "切断"}）`,
    )
  }
  if (data.length === 0)
    throw new OpenRouterError("応答に音声が含まれていません")
  return { data, mimeType: "audio/mpeg" }
}

async function* readEventData(response: Response) {
  const decoder = new TextDecoder()
  let rest = ""
  for await (const chunk of readChunks(response)) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n")
    rest = lines.pop() ?? ""
    for (const line of lines) {
      if (line.startsWith("data:")) yield line.slice("data:".length).trim()
    }
  }
}
