import { afterEach, describe, expect, test } from "bun:test"
import { generate } from "../src/client/generate"
import {
  addPrompt,
  clearPrompts,
  type History,
  parseHistory,
  removePrompt,
  SAMPLES,
} from "../src/client/prompts"
import {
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

const signal = new AbortController().signal

const playgroundUrl = (mcpUrl: URL) =>
  new URL("/api/playground/generate", mcpUrl)

describe("画面からの生成", () => {
  test("画像は既定と別のモデルと条件で生成し、既定設定を変えない", async () => {
    const { client, url, requests } = await setup(cleanups, imageReply, {
      env: { IMAGE_MODEL: "example/default-image" },
    })
    const result = await generate(
      "image",
      {
        model: "example/trial-image",
        text: "赤い傘",
        aspectRatio: "16:9",
        quality: "low",
      },
      { signal, url: playgroundUrl(url) },
    )
    expect(requests[0]?.body).toMatchObject({
      model: "example/trial-image",
      prompt: "赤い傘",
      aspect_ratio: "16:9",
      quality: "low",
    })
    expect(result).toEqual({
      ok: true,
      text: expect.stringContaining("example/trial-image"),
      media: {
        type: "image",
        src: `data:image/webp;base64,${btoa("image-bytes")}`,
      },
    })
    await client.callTool({
      name: "generate_image",
      arguments: { prompt: "青" },
    })
    expect(requests[1]?.body.model).toBe("example/default-image")
  })

  test("任意の条件を省くと OpenRouter に送らない", async () => {
    const { url, requests } = await setup(cleanups, imageReply)
    await generate(
      "image",
      { model: "example/trial-image", text: "赤い傘" },
      { signal, url: playgroundUrl(url) },
    )
    expect(requests[0]?.body).not.toContainAnyKeys(["aspect_ratio", "quality"])
  })

  test.each([
    [undefined, undefined],
    ["Puck", "Puck"],
  ])(
    "読み上げの話者 %s は %s で生成し、既定の話者を勝手に使わない",
    async (voice, sent) => {
      const { url, requests } = await setup(
        cleanups,
        () =>
          new Response("mp3-bytes", {
            headers: { "content-type": "audio/mpeg" },
          }),
      )
      const result = await generate(
        "speech",
        { model: "example/trial-speech", text: "こんにちは", voice },
        { signal, url: playgroundUrl(url) },
      )
      expect(requests[0]?.body.model).toBe("example/trial-speech")
      expect(requests[0]?.body.voice).toBe(sent)
      expect(result.media).toEqual({
        type: "audio",
        src: `data:audio/mpeg;base64,${btoa("mp3-bytes")}`,
      })
    },
  )

  test("BGM は指定したモデルで再生できる形で返す", async () => {
    const { url, requests } = await setup(cleanups, () =>
      sse(audioFrame(btoa("abc")), stopFrame, "[DONE]"),
    )
    const result = await generate(
      "bgm",
      { model: "example/trial-bgm", text: "lo-fi" },
      { signal, url: playgroundUrl(url) },
    )
    expect(requests[0]?.body.model).toBe("example/trial-bgm")
    expect(result.media).toEqual({
      type: "audio",
      src: `data:audio/mpeg;base64,${btoa("abc")}`,
    })
  })

  test("失敗したら理由を伝える", async () => {
    const { url } = await setup(cleanups, () => errorReply(401, "no auth"))
    const result = await generate(
      "image",
      { model: "example/trial-image", text: "赤い傘" },
      { signal, url: playgroundUrl(url) },
    )
    expect(result).toEqual({
      ok: false,
      text: "画像の生成に失敗しました: OpenRouter の API キーが無効です",
    })
  })

  test("不正な入力は 400 で断り、OpenRouter に送らない", async () => {
    const { url, requests } = await setup(cleanups, imageReply)
    const result = await generate(
      "image",
      { model: " ", text: "赤い傘" },
      { signal, url: playgroundUrl(url) },
    )
    expect(result.ok).toBe(false)
    expect(requests).toHaveLength(0)
  })

  test("HTTP 200 でも想定外の応答ならエラー結果を返す", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("<html>login</html>", { status: 200 }),
    })
    cleanups.defer(() => server.stop(true))
    const result = await generate(
      "image",
      { model: "example/trial-image", text: "赤い傘" },
      { signal, url: server.url },
    )
    expect(result).toEqual({
      ok: false,
      text: "サーバーの応答を読み取れませんでした",
    })
  })

  test("HTTP 200 の JSON でも形が不正ならエラー結果を返す", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => Response.json({}),
    })
    cleanups.defer(() => server.stop(true))
    const result = await generate(
      "image",
      { model: "example/trial-image", text: "赤い傘" },
      { signal, url: server.url },
    )
    expect(result).toEqual({
      ok: false,
      text: "サーバーの応答を読み取れませんでした",
    })
  })

  test("許可していない Host と Origin は 403 で断る", async () => {
    const { url, requests } = await setup(cleanups, imageReply)
    const endpoint = playgroundUrl(url)
    const post = (headers: Record<string, string>) =>
      fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({
          kind: "image",
          model: "example/trial-image",
          prompt: "赤い傘",
        }),
      })
    expect((await post({ host: "evil.example.com" })).status).toBe(403)
    expect((await post({ origin: "https://evil.example.com" })).status).toBe(
      403,
    )
    expect(requests).toHaveLength(0)
  })

  test("中断すると OpenRouter への要求も止まる", async () => {
    const started = Promise.withResolvers<void>()
    const stopped = Promise.withResolvers<void>()
    const { url } = await setup(cleanups, (_body, init) => {
      init.signal?.addEventListener("abort", () => stopped.resolve())
      started.resolve()
      return new Promise<never>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("abort")))
      })
    })
    const controller = new AbortController()
    const running = generate(
      "image",
      { model: "example/trial-image", text: "赤い傘" },
      { signal: controller.signal, url: playgroundUrl(url) },
    )
    const rejected = expect(running).rejects.toThrow()
    await started.promise
    controller.abort()
    await rejected
    await stopped.promise
  })
})

describe("プロンプトの履歴", () => {
  const history: History = { image: ["b", "a"], speech: ["c"], bgm: [] }

  test("新しい文は、その種類の先頭に前後の空白を除いて積む", () => {
    expect(addPrompt(history, "image", " new\n")).toEqual({
      ...history,
      image: ["new", "b", "a"],
    })
  })

  test("使ったことのある文は増やさず先頭へ移す", () => {
    expect(addPrompt(history, "image", "a").image).toEqual(["a", "b"])
  })

  test.each(["", "  ", SAMPLES.image])("%p は積まない", (text) => {
    expect(addPrompt(history, "image", text)).toEqual(history)
  })

  test("1 件だけ、または種類ごとに消せる", () => {
    expect(removePrompt(history, "image", "b")).toEqual({
      ...history,
      image: ["a"],
    })
    expect(clearPrompts(history, "image")).toEqual({ ...history, image: [] })
  })

  test("保存した内容を読み戻せる", () => {
    expect(parseHistory(JSON.stringify(history))).toEqual(history)
  })

  test.each([null, "{", "1", "[]", '{"image":"a","speech":[1,"c"]}'])(
    "壊れた保存内容 %p は、読める文だけを使う",
    (raw) => {
      const speech = raw?.includes("c") ? ["c"] : []
      expect(parseHistory(raw)).toEqual({ image: [], speech, bgm: [] })
    },
  )
})
