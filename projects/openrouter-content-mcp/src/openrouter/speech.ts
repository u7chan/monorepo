import { type Media, OpenRouterError, type Post, readBytes } from "./client"

export type SpeechRequest = { model: string; text: string; voice?: string }

type Format = "mp3" | "pcm"

const supportedFormatPatterns = [
  /only supports response_format\s*=\s*["']?(pcm|mp3)/i,
  /is not supported\b[\s\S]*?\bsupported(?:\s+formats?)?\s*:\s*["']?(pcm|mp3)/i,
]

export function createSpeechGenerator(post: Post) {
  const knownFormats = new Map<string, Format>()

  return async (
    { model, text, voice }: SpeechRequest,
    signal: AbortSignal,
  ): Promise<Media> => {
    const request = (format: Format) =>
      post(
        "/audio/speech",
        { model, input: text, voice, response_format: format },
        signal,
      )

    const format = knownFormats.get(model) ?? "mp3"
    // 対応形式はモデル一覧の API からは分からず、違う形式を送ったときの 400 で初めて分かる
    const response = await request(format).catch((error: unknown) => {
      const supported = supportedFormatOf(error)
      if (!supported || supported === format) throw error
      knownFormats.set(model, supported)
      return request(supported)
    })
    return toMedia(
      await readBytes(response),
      response.headers.get("content-type") ?? "",
    )
  }
}

function supportedFormatOf(error: unknown) {
  if (!(error instanceof OpenRouterError) || error.status !== 400) return
  for (const pattern of supportedFormatPatterns) {
    const format = pattern.exec(error.detail ?? "")?.[1]
    if (format) return format.toLowerCase() as Format
  }
}

function toMedia(data: Buffer, contentType: string): Media {
  if (data.length === 0) throw new OpenRouterError("応答の音声が空です")

  const [mediaType = "", ...rest] = contentType
    .toLowerCase()
    .split(";")
    .map((part) => part.trim())
  if (mediaType === "audio/mpeg") return { data, mimeType: "audio/mpeg" }

  const parameters = new URLSearchParams(rest.join("&"))
  const sampleRate = Number(parameters.get("rate"))
  const channels = Number(parameters.get("channels"))
  if (mediaType !== "audio/pcm" || !(sampleRate > 0) || !(channels > 0)) {
    throw new OpenRouterError(`未対応の音声形式です: ${contentType}`)
  }
  return { data: toWav(data, sampleRate, channels), mimeType: "audio/wav" }
}

function toWav(pcm: Buffer, sampleRate: number, channels: number) {
  const bytesPerSample = 2
  const header = Buffer.alloc(44)
  header.write("RIFF", 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write("WAVEfmt ", 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * channels * bytesPerSample, 28)
  header.writeUInt16LE(channels * bytesPerSample, 32)
  header.writeUInt16LE(bytesPerSample * 8, 34)
  header.write("data", 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}
