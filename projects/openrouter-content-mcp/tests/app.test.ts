import { afterEach, describe, expect, test } from "bun:test"
import {
  apiKey,
  audioFrame,
  errorReply,
  imageReply,
  setup,
  sse,
  stopFrame,
} from "./helpers"

let cleanups = new AsyncDisposableStack()

afterEach(async () => {
  const current = cleanups
  cleanups = new AsyncDisposableStack()
  await current.disposeAsync()
})

const untilAborted = (signal: AbortSignal | null | undefined) =>
  new Promise<never>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason))
  })

const generateImage = {
  name: "generate_image",
  arguments: { prompt: "赤い傘" },
}
const generateSpeech = {
  name: "generate_speech",
  arguments: { text: "こんにちは" },
}
const generateBgm = { name: "generate_bgm", arguments: { prompt: "lo-fi" } }

describe.each(["auto", "legacy"] as const)("%s クライアント", (mode) => {
  test("すべてのツールを列挙できる", async () => {
    const { client } = await setup(cleanups, imageReply, { mode })
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name)).toEqual([
      "generate_image",
      "generate_speech",
      "generate_bgm",
      "get_balance",
    ])
  })

  test("生成が終わるまで進捗を通知し、最後に結果を返す", async () => {
    const enoughProgress = Promise.withResolvers<void>()
    const { client } = await setup(
      cleanups,
      async () => {
        await enoughProgress.promise
        return imageReply()
      },
      { mode, progressIntervalMs: 5 },
    )
    const progress: number[] = []
    const result = await client.callTool(generateImage, {
      onprogress: (update) => {
        progress.push(update.progress)
        if (progress.length === 2) enoughProgress.resolve()
      },
    })
    expect(progress.slice(0, 2)).toEqual([1, 2])
    expect(result.isError).toBeFalsy()
  })
})

describe("generate_image", () => {
  test("指定した条件を OpenRouter に送り、画像を返す", async () => {
    const { client, requests } = await setup(cleanups, imageReply, {
      env: { IMAGE_MODEL: "example/image" },
    })
    const result = await client.callTool({
      name: "generate_image",
      arguments: { prompt: "赤い傘", aspectRatio: "16:9", quality: "low" },
    })
    expect(requests[0]?.url).toBe("https://openrouter.ai/api/v1/images")
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${apiKey}`)
    expect(requests[0]?.body).toEqual({
      model: "example/image",
      prompt: "赤い傘",
      n: 1,
      aspect_ratio: "16:9",
      quality: "low",
    })
    expect(result.content[1]).toEqual({
      type: "image",
      data: btoa("image-bytes"),
      mimeType: "image/webp",
    })
  })

  test("画像を含まない応答はツールのエラーになる", async () => {
    const { client } = await setup(cleanups, () => Response.json({ data: [] }))
    const result = await client.callTool(generateImage)
    expect(result.isError).toBe(true)
  })
})

describe("generate_speech", () => {
  const mp3 = () =>
    new Response("mp3-bytes", { headers: { "content-type": "audio/mpeg" } })

  test("既定の声で MP3 を要求し、音声を返す", async () => {
    const { client, requests } = await setup(cleanups, mp3)
    const result = await client.callTool(generateSpeech)
    expect(requests[0]?.url).toBe("https://openrouter.ai/api/v1/audio/speech")
    expect(requests[0]?.body).toEqual({
      model: "google/gemini-3.8-flash-tts",
      input: "こんにちは",
      voice: "Zephyr",
      response_format: "mp3",
    })
    expect(result.content[1]).toEqual({
      type: "audio",
      data: btoa("mp3-bytes"),
      mimeType: "audio/mpeg",
    })
  })

  test("声を指定すると既定の声より優先する", async () => {
    const { client, requests } = await setup(cleanups, mp3)
    await client.callTool({
      name: "generate_speech",
      arguments: { text: "こんにちは", voice: "Puck" },
    })
    expect(requests[0]?.body.voice).toBe("Puck")
  })

  test.each([
    'This model only supports response_format="pcm"',
    'response_format "mp3" is not supported. Supported formats: pcm',
  ])(
    "PCM だけのモデルは 1 度だけ送り直して WAV で返し、次からは PCM を要求する: %s",
    async (message) => {
      const { client, requests } = await setup(cleanups, (body) =>
        body.response_format === "pcm"
          ? new Response(new Uint8Array([1, 2, 3, 4]), {
              headers: { "content-type": "audio/pcm;rate=24000;channels=1" },
            })
          : errorReply(400, message),
      )
      const result = await client.callTool(generateSpeech)
      await client.callTool(generateSpeech)

      expect(requests.map(({ body }) => body.response_format)).toEqual([
        "mp3",
        "pcm",
        "pcm",
      ])
      const audio = result.content[1]
      if (audio?.type !== "audio") throw new Error("音声がない")
      expect(audio.mimeType).toBe("audio/wav")
      const wav = Buffer.from(audio.data, "base64")
      expect(wav.toString("latin1", 0, 4)).toBe("RIFF")
      expect(wav.readUInt32LE(24)).toBe(24_000)
      expect([...wav.subarray(44)]).toEqual([1, 2, 3, 4])
    },
  )

  test("形式と関係のない 400 は送り直さない", async () => {
    const { client, requests } = await setup(cleanups, () =>
      errorReply(400, "unknown voice"),
    )
    const result = await client.callTool(generateSpeech)
    expect(result.isError).toBe(true)
    expect(requests).toHaveLength(1)
  })

  test("送り直しを含めて制限時間内に終わらなければ打ち切る", async () => {
    const { client, requests } = await setup(
      cleanups,
      async (body, init) => {
        await Promise.race([Bun.sleep(70), untilAborted(init.signal)])
        return body.response_format === "pcm"
          ? new Response(new Uint8Array([1, 2]), {
              headers: { "content-type": "audio/pcm;rate=24000;channels=1" },
            })
          : errorReply(400, "only supports response_format=pcm")
      },
      { timeoutMs: 100 },
    )
    const result = await client.callTool(generateSpeech)
    expect(requests).toHaveLength(2)
    expect(JSON.stringify(result.content)).toContain("時間内に完了しません")
  })

  test("長すぎる文章は OpenRouter に送らない", async () => {
    const { client, requests } = await setup(cleanups, mp3)
    const result = await client.callTool({
      name: "generate_speech",
      arguments: { text: "あ".repeat(1_201) },
    })
    expect(result.isError).toBe(true)
    expect(requests).toHaveLength(0)
  })
})

describe("generate_bgm", () => {
  test("ボーカルなしを指示し、分割された音声をつないで返す", async () => {
    const { client, requests } = await setup(cleanups, () =>
      sse(
        audioFrame(btoa("a")),
        audioFrame(btoa("bcdef").slice(0, 3)),
        audioFrame(btoa("bcdef").slice(3)),
        stopFrame,
        "[DONE]",
      ),
    )
    const result = await client.callTool(generateBgm)
    expect(requests[0]?.url).toBe(
      "https://openrouter.ai/api/v1/chat/completions",
    )
    expect(requests[0]?.body).toMatchObject({
      model: "google/lyria-3-clip-preview",
      messages: [
        { role: "user", content: "lo-fi\n\nInstrumental only, no vocals." },
      ],
      audio: { format: "mp3" },
      stream: true,
    })
    expect(result.content[1]).toEqual({
      type: "audio",
      data: btoa("abcdef"),
      mimeType: "audio/mpeg",
    })
  })

  test("音声を含まない使用量だけのイベントは読み飛ばす", async () => {
    const { client } = await setup(cleanups, () =>
      sse(
        audioFrame(btoa("abc")),
        stopFrame,
        { choices: [], usage: { completion_tokens: 1 } },
        "[DONE]",
      ),
    )
    const result = await client.callTool(generateBgm)
    expect(result.isError).toBeFalsy()
  })

  test.each([
    ["途中で切断", [audioFrame(btoa("abc"))]],
    ["ストリーム内のエラー", [{ error: { message: "overloaded" } }]],
    ["音声なしの完了", [stopFrame, "[DONE]"]],
    [
      "壊れた JSON を挟む応答",
      [audioFrame(btoa("abc")), '{"choices":[{"delta":', stopFrame, "[DONE]"],
    ],
    [
      "想定外の形を挟む応答",
      [audioFrame(btoa("abc")), { choices: "?" }, stopFrame, "[DONE]"],
    ],
  ])("%s はツールのエラーになる", async (_name, events) => {
    const { client } = await setup(cleanups, () => sse(...events))
    const result = await client.callTool(generateBgm)
    expect(result.isError).toBe(true)
  })
})

describe("失敗の扱い", () => {
  const longError = { error: { message: `${apiKey} ${"x".repeat(2_000)}` } }

  test.each([
    [
      "HTTP 400",
      generateImage,
      () => Response.json(longError, { status: 400 }),
    ],
    ["HTTP 200 の画像応答", generateImage, () => Response.json(longError)],
    ["HTTP 200 の BGM 応答", generateBgm, () => sse(longError)],
  ])(
    "%s のエラー文は API キーを伏せ、長さを抑えて返す",
    async (_name, call, reply) => {
      const { client } = await setup(cleanups, reply)
      const result = await client.callTool(call)
      const text = JSON.stringify(result.content)
      expect(result.isError).toBe(true)
      expect(text).toContain("***")
      expect(text).not.toContain(apiKey)
      expect(text.length).toBeLessThan(700)
    },
  )

  test.each([
    [401, "API キーが無効"],
    [402, "残高が不足"],
    [429, "レート制限"],
    [500, "HTTP 500"],
  ])("HTTP %d は理由を伝え、API キーを含めない", async (status, reason) => {
    const { client } = await setup(cleanups, () =>
      errorReply(status, `failed for ${apiKey}`),
    )
    const result = await client.callTool(generateImage)
    const text = JSON.stringify(result.content)
    expect(result.isError).toBe(true)
    expect(text).toContain(reason)
    expect(text).not.toContain(apiKey)
  })

  test("時間内に終わらない生成は打ち切る", async () => {
    const { client } = await setup(
      cleanups,
      (_body, init) => untilAborted(init.signal),
      { timeoutMs: 20 },
    )
    const result = await client.callTool(generateImage)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain("時間内に完了しません")
  })

  test("クライアントが中断すると OpenRouter への要求も止まる", async () => {
    const started = Promise.withResolvers<void>()
    const aborted = Promise.withResolvers<void>()
    const { client } = await setup(cleanups, (_body, init) => {
      init.signal?.addEventListener("abort", () => aborted.resolve())
      started.resolve()
      return untilAborted(init.signal)
    })
    const controller = new AbortController()
    const call = client.callTool(generateImage, { signal: controller.signal })
    const rejected = expect(call).rejects.toThrow()
    await started.promise
    controller.abort()
    await rejected
    await aborted.promise
  })
})

test("許可していない Host と Origin は 403", async () => {
  const { url } = await setup(cleanups, imageReply)
  const post = (headers: Record<string, string>) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: "{}",
    })
  const badHost = await post({ host: "evil.example.com" })
  const badOrigin = await post({ origin: "https://evil.example.com" })
  expect([badHost.status, badOrigin.status]).toEqual([403, 403])
})
