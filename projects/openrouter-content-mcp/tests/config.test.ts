import { describe, expect, test } from "bun:test"
import { loadConfig } from "../src/config"

const required = { OPENROUTER_API_KEY: "test-key" }

describe("loadConfig", () => {
  test.each([undefined, "", "  "])(
    "API キーが %j なら起動時に拒否する",
    (value) => {
      expect(() => loadConfig({ OPENROUTER_API_KEY: value })).toThrow(
        "OPENROUTER_API_KEY",
      )
    },
  )

  test("API キー以外は省略でき、空の値も未指定として扱う", () => {
    const config = loadConfig(required)
    expect(config).toMatchObject({
      host: "127.0.0.1",
      port: 3000,
      allowedHosts: [],
    })
    expect(
      loadConfig({ ...required, HOST: "", PORT: " ", IMAGE_MODEL: "" }),
    ).toEqual(config)
  })

  test("ALLOWED_HOSTS はカンマ区切りで、空白と空要素を無視する", () => {
    const { allowedHosts } = loadConfig({
      ...required,
      ALLOWED_HOSTS: "a.example.com, b.example.com,",
    })
    expect(allowedHosts).toEqual(["a.example.com", "b.example.com"])
  })

  test("音声モデルだけを変えると、既定の声は使わない", () => {
    const { defaults } = loadConfig({
      ...required,
      SPEECH_MODEL: "example/tts",
    })
    expect(defaults.speech.voice).toBeUndefined()
  })

  test("SPEECH_VOICE はどのモデルでも使う", () => {
    const { defaults } = loadConfig({
      ...required,
      SPEECH_MODEL: "example/tts",
      SPEECH_VOICE: "alice",
    })
    expect(defaults.speech.voice).toBe("alice")
  })
})
