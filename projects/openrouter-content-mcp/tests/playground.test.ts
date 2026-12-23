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

describe("画面からの生成", () => {
  test("画像は指定した条件で生成し、表示できる形と使用モデルを返す", async () => {
    const { url, requests } = await setup(cleanups, imageReply, {
      env: { IMAGE_MODEL: "example/image" },
    })
    const result = await generate(
      "image",
      { text: "赤い傘", aspectRatio: "16:9", quality: "low" },
      { signal, url },
    )
    expect(requests[0]?.body).toMatchObject({
      prompt: "赤い傘",
      aspect_ratio: "16:9",
      quality: "low",
    })
    expect(result).toEqual({
      ok: true,
      text: expect.stringContaining("example/image"),
      media: {
        type: "image",
        src: `data:image/webp;base64,${btoa("image-bytes")}`,
      },
    })
  })

  test("任意の条件を省くと OpenRouter に送らない", async () => {
    const { url, requests } = await setup(cleanups, imageReply)
    await generate("image", { text: "赤い傘" }, { signal, url })
    expect(requests[0]?.body).not.toContainAnyKeys(["aspect_ratio", "quality"])
  })

  test.each([
    [undefined, "Zephyr"],
    ["Puck", "Puck"],
  ])("読み上げの話者 %s は %s で生成する", async (voice, sent) => {
    const { url, requests } = await setup(
      cleanups,
      () =>
        new Response("mp3-bytes", {
          headers: { "content-type": "audio/mpeg" },
        }),
    )
    const result = await generate(
      "speech",
      { text: "こんにちは", voice },
      { signal, url },
    )
    expect(requests[0]?.body).toMatchObject({
      input: "こんにちは",
      voice: sent,
    })
    expect(result.media).toEqual({
      type: "audio",
      src: `data:audio/mpeg;base64,${btoa("mp3-bytes")}`,
    })
  })

  test("BGM は再生できる形で返す", async () => {
    const { url } = await setup(cleanups, () =>
      sse(audioFrame(btoa("abc")), stopFrame, "[DONE]"),
    )
    const result = await generate("bgm", { text: "lo-fi" }, { signal, url })
    expect(result.media).toEqual({
      type: "audio",
      src: `data:audio/mpeg;base64,${btoa("abc")}`,
    })
  })

  test("失敗したらツールが返した理由を伝える", async () => {
    const { url } = await setup(cleanups, () => errorReply(401, "no auth"))
    const result = await generate("image", { text: "赤い傘" }, { signal, url })
    expect(result).toEqual({
      ok: false,
      text: "画像の生成に失敗しました: OpenRouter の API キーが無効です",
      media: undefined,
    })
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
      { text: "赤い傘" },
      { signal: controller.signal, url },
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
