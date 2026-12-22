import { afterEach, describe, expect, test } from "bun:test"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { createSettingsStore } from "../src/settings"
import type { Settings } from "../src/shared/contract"
import { createDataDir, imageReply, setup } from "./helpers"

let cleanups = new AsyncDisposableStack()

afterEach(async () => {
  const current = cleanups
  cleanups = new AsyncDisposableStack()
  await current.disposeAsync()
})

const defaults: Settings = {
  image: "env/image",
  speech: { model: "env/tts", voice: "alice" },
  bgm: "env/bgm",
  costMasterUrl: "",
}

describe("設定の保存", () => {
  test("保存した項目だけが環境変数より優先し、再起動しても残る", async () => {
    const dir = join(await createDataDir(cleanups), "not-created-yet")
    createSettingsStore(dir, defaults).update({ image: "saved/image" })

    const restarted = createSettingsStore(dir, { ...defaults, bgm: "new/bgm" })
    expect(restarted.current()).toEqual({
      ...defaults,
      image: "saved/image",
      bgm: "new/bgm",
    })
    expect(await readdir(dir)).toEqual(["settings.json"])
  })

  test("話者なしで保存すると、環境変数の話者を引き継がない", async () => {
    const dir = await createDataDir(cleanups)
    const store = createSettingsStore(dir, defaults)
    store.update({ speech: { model: "saved/tts" } })
    expect(store.current().speech).toEqual({ model: "saved/tts" })
  })

  test("壊れたファイルでは、場所を伝えて起動しない", async () => {
    const dir = await createDataDir(cleanups)
    const file = join(dir, "settings.json")
    await Bun.write(file, "{")
    expect(() => createSettingsStore(dir, defaults)).toThrow(file)
  })
})

describe("/api/settings", () => {
  const patch = (url: URL, body: unknown, headers = {}) =>
    fetch(new URL("/api/settings", url), {
      method: "PATCH",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    })

  test("保存したモデルを、接続中のクライアントの次の呼び出しから使う", async () => {
    const { client, requests, url } = await setup(cleanups, imageReply)
    const call = {
      name: "generate_image",
      arguments: { prompt: "赤い傘" },
    }
    await client.callTool(call)
    const saved = await patch(url, { image: "example/cheap" })
    await client.callTool(call)

    expect(await saved.json()).toMatchObject({ image: "example/cheap" })
    expect(requests.map(({ body }) => body.model)).toEqual([
      "openai/gpt-image-2.6-flare",
      "example/cheap",
    ])
  })

  test.each([
    [{ image: " " }],
    [{ speech: { voice: "alice" } }],
    [{ costMasterUrl: "ftp://cost-master.example.com/api/models" }],
    [{ costMasterUrl: "https://user:pass@cost-master.example.com/" }],
    ["text"],
  ])("不正な値 %j は 400 で、設定を変えない", async (body) => {
    const { url } = await setup(cleanups, imageReply)
    const settingsUrl = new URL("/api/settings", url)
    const before = await (await fetch(settingsUrl)).json()
    const response = await patch(url, body)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: expect.any(String) })
    expect(await (await fetch(settingsUrl)).json()).toEqual(before)
  })

  test("コストマスタの URL は、サービス名でも指定でき、空にすると解除できる", async () => {
    const { url } = await setup(cleanups, imageReply)
    const costMasterUrl = "http://cost-master:3100/api/models"
    const saved = await patch(url, { costMasterUrl })
    expect(await saved.json()).toMatchObject({ costMasterUrl })
    const cleared = await patch(url, { costMasterUrl: "" })
    expect(await cleared.json()).toMatchObject({ costMasterUrl: "" })
  })

  test("別サイトからの変更は 403", async () => {
    const { url } = await setup(cleanups, imageReply)
    const response = await patch(
      url,
      { image: "example/expensive" },
      { origin: "https://evil.example.com" },
    )
    expect(response.status).toBe(403)
  })
})
