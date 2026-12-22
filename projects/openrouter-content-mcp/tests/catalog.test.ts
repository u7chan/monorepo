import { describe, expect, test } from "bun:test"
import { createCatalogLoader } from "../src/catalog"

const costMasterUrl = "https://cost-master.example.com/api/models"

const listed = (id: string, extra = {}) => ({
  id,
  name: id.toUpperCase(),
  architecture: { input_modalities: ["text"] },
  ...extra,
})

const priced = (modelId: string, extra = {}) => ({
  provider: "openrouter",
  modelId,
  kind: "image",
  billable: "output_image",
  unit: "image",
  variant: "",
  costUsd: 0.01,
  currency: "USD",
  enabled: true,
  note: null,
  ...extra,
})

const replies = {
  "/api/v1/images/models": () =>
    Response.json({
      data: [
        listed("a/image"),
        listed("b/image"),
        listed("a/remove-background", {
          architecture: { input_modalities: ["image"] },
        }),
        { id: 1 },
      ],
    }),
  "/api/v1/models?output_modalities=speech": () =>
    Response.json({ data: [listed("a/tts", { supported_voices: ["Kore"] })] }),
  "/api/v1/models?output_modalities=audio": () =>
    Response.json({
      data: [
        listed("a/song", { pricing: { prompt: "0", request: "0.04" } }),
        listed("a/chat", { pricing: { prompt: "0.1", audio: "0.2" } }),
      ],
    }),
  "/api/models": () =>
    Response.json({
      version: 1,
      fetchedAt: 1_794_600_000_000,
      models: [priced("a/image")],
    }),
}

function load(
  overrides: Partial<
    Record<keyof typeof replies, () => Response | Promise<Response>>
  > = {},
  url = costMasterUrl,
) {
  const requests: string[] = []
  const loadCatalog = createCatalogLoader({
    timeoutMs: 50,
    fetch: async (target, init) => {
      requests.push(target)
      const { pathname, search } = new URL(target)
      const reply = { ...replies, ...overrides }[
        `${pathname}${search}` as keyof typeof replies
      ]
      return Promise.race([
        reply(),
        new Promise<never>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          )
        }),
      ])
    },
  })
  return loadCatalog(url).then((catalog) => ({ catalog, requests }))
}

describe("モデルの一覧", () => {
  test("文章から生成できないモデルと、読めない行を除く", async () => {
    const { catalog } = await load()
    expect(catalog.models.image.map(({ id }) => id)).toEqual([
      "a/image",
      "b/image",
    ])
    expect(catalog.models.speech[0]).toMatchObject({
      name: "A/TTS",
      voices: ["Kore"],
    })
  })

  test("BGM は 1 回ごとの料金を持つモデルだけを、その価格付きで返す", async () => {
    const { catalog } = await load()
    expect(catalog.models.bgm).toEqual([
      {
        id: "a/song",
        name: "A/SONG",
        voices: [],
        prices: [
          { unit: "request", side: "output", variant: "", costUsd: 0.04 },
        ],
        hidden: false,
      },
    ])
  })

  test("1 つの一覧が失敗しても、ほかの一覧は返す", async () => {
    const { catalog } = await load({
      "/api/v1/images/models": () => new Response(null, { status: 503 }),
    })
    expect(catalog.models.image).toEqual([])
    expect(catalog.models.speech).toHaveLength(1)
    expect(catalog.errors).toEqual({ image: "HTTP 503 が返りました" })
  })
})

describe("cost-master の価格", () => {
  test("URL が未設定なら問い合わせず、価格なしで返す", async () => {
    const { catalog, requests } = await load({}, "")
    expect(requests).toHaveLength(3)
    expect(catalog.models.image[0]?.prices).toEqual([])
    expect(catalog.costFetchedAt).toBeUndefined()
    expect(catalog.errors).toEqual({})
  })

  test("同じ id のモデルに、価格と「出さない」を重ねる", async () => {
    const { catalog } = await load({
      "/api/models": () =>
        Response.json({
          fetchedAt: 1,
          models: [
            priced("a/image", { variant: "1k" }),
            priced("a/image", { variant: "2k", costUsd: 0.02 }),
            priced("b/image", { enabled: false }),
            priced("a/tts", {
              billable: "input_text",
              unit: "character",
              costUsd: 0,
            }),
          ],
        }),
    })
    expect(catalog.costFetchedAt).toBe(1)
    expect(catalog.models.image).toMatchObject([
      {
        prices: [
          { unit: "image", side: "output", variant: "1k", costUsd: 0.01 },
          { unit: "image", side: "output", variant: "2k", costUsd: 0.02 },
        ],
        hidden: false,
      },
      { hidden: true },
    ])
    expect(catalog.models.speech[0]?.prices).toEqual([
      { unit: "character", side: "input", variant: "", costUsd: 0 },
    ])
  })

  test("読めない価格の行は 0 にせず捨てる", async () => {
    const { catalog } = await load({
      "/api/models": () =>
        Response.json({
          fetchedAt: 1,
          models: [
            priced("a/image", { costUsd: -1 }),
            priced("a/image", { unit: "gallon" }),
            priced("a/image", { currency: "JPY" }),
            priced("b/image"),
          ],
        }),
    })
    expect(catalog.models.image[0]?.prices).toEqual([])
    expect(catalog.models.image[1]?.prices).toHaveLength(1)
  })

  test.each([
    [
      "HTML を返す URL",
      () => new Response("<!doctype html>"),
      "/api/models まで",
    ],
    [
      "形の違う JSON",
      () => Response.json({ models: [{}] }),
      "/api/models まで",
    ],
    [
      "リダイレクト",
      () => Response.redirect("https://example.com/", 302),
      "HTTP 302",
    ],
    ["503", () => new Response(null, { status: 503 }), "HTTP 503"],
    ["無応答", () => new Promise<Response>(() => {}), "時間内に応答"],
    [
      "接続の失敗",
      () => Promise.reject(new TypeError("refused")),
      "接続できません",
    ],
  ])("%s でも一覧は返し、理由を伝える", async (_name, reply, reason) => {
    const { catalog } = await load({ "/api/models": reply })
    expect(catalog.models.image).toHaveLength(2)
    expect(catalog.models.image[0]?.prices).toEqual([])
    expect(catalog.errors.cost).toContain(reason)
  })
})
