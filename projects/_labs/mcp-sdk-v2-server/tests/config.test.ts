import { describe, expect, test } from "bun:test"
import { loadConfig } from "../src/config"

describe("loadConfig", () => {
  test("未指定なら localhost の 3000 番で、追加の許可ホストはない", () => {
    expect(loadConfig({})).toEqual({
      host: "127.0.0.1",
      port: 3000,
      allowedHosts: [],
    })
  })

  test.each(["", "  "])("空の値 %j は未指定として扱う", (value) => {
    expect(
      loadConfig({ HOST: value, PORT: value, ALLOWED_HOSTS: value }),
    ).toEqual(loadConfig({}))
  })

  test("ALLOWED_HOSTS はカンマ区切りで、空白と空要素を無視する", () => {
    const { allowedHosts } = loadConfig({
      ALLOWED_HOSTS: "a.example.com, b.example.com,",
    })
    expect(allowedHosts).toEqual(["a.example.com", "b.example.com"])
  })

  test("不正な PORT は起動時に拒否する", () => {
    expect(() => loadConfig({ PORT: "abc" })).toThrow()
  })
})
