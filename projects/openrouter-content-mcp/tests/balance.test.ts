import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { describeExpiry, formatUsd } from "../src/client/format"
import { createLatest } from "../src/client/latest"
import { apiKey, errorReply, imageReply, setup } from "./helpers"

let cleanups = new AsyncDisposableStack()

afterEach(async () => {
  const current = cleanups
  cleanups = new AsyncDisposableStack()
  await current.disposeAsync()
})

const keyData = {
  limit: 5,
  limit_remaining: 4.5,
  usage_daily: 0.25,
  usage_monthly: 0.5,
  expires_at: "2030-01-31T00:00:00.000Z",
}
const key = {
  limit: 5,
  limitRemaining: 4.5,
  usageDaily: 0.25,
  usageMonthly: 0.5,
  expiresAt: "2030-01-31T00:00:00.000Z",
}
const credits = () =>
  Response.json({ data: { total_credits: 20, total_usage: 12.5 } })
const forbidden = () => errorReply(403, "management key required")

const load = async (
  keyReply: () => Response,
  creditsReply: () => Response = credits,
) => {
  const requests: { path: string; init: RequestInit }[] = []
  const { client, url } = await setup(cleanups, imageReply, {
    balanceReply: (path, init) => {
      requests.push({ path, init })
      return path === "/api/v1/key" ? keyReply() : creditsReply()
    },
  })
  const tool = await client.callTool({ name: "get_balance", arguments: {} })
  const page = await fetch(new URL("/api/balance", url))
  return { requests, tool, status: page.status, body: await page.json() }
}

describe("残高の取得", () => {
  test("キーの残り・期限と口座の残高を、ツールと画面に同じ形で返す", async () => {
    const { requests, tool, body } = await load(() =>
      Response.json({ data: keyData }),
    )
    const expected = {
      key,
      account: { remaining: 7.5, totalCredits: 20, totalUsage: 12.5 },
    }
    expect(body).toEqual(expected)
    expect(tool.structuredContent).toEqual(expected)
    expect(tool.content).toEqual([
      { type: "text", text: JSON.stringify(expected) },
    ])
    for (const { init } of requests) {
      expect(init.method ?? "GET").toBe("GET")
      expect(new Headers(init.headers).get("authorization")).toBe(
        `Bearer ${apiKey}`,
      )
    }
  })

  test("上限も期限もないキーは null を返す", async () => {
    const { body, tool } = await load(() =>
      Response.json({
        data: {
          ...keyData,
          limit: null,
          limit_remaining: null,
          expires_at: null,
        },
      }),
    )
    expect(body.key).toEqual({
      ...key,
      limit: null,
      limitRemaining: null,
      expiresAt: null,
    })
    expect(tool.isError).toBeFalsy()
  })

  test.each([
    ["403", forbidden],
    ["500", () => errorReply(500, "down")],
    ["想定外の形", () => Response.json({})],
  ])(
    "口座の残高が %s で取れなくても、キーの残りは返す",
    async (_name, reply) => {
      using _log = spyOn(console, "error").mockImplementation(() => {})
      const { body, tool } = await load(
        () => Response.json({ data: keyData }),
        reply,
      )
      expect(body).toEqual({ key })
      expect(tool.structuredContent).toEqual({ key })
    },
  )

  test.each([
    ["無効なキー", () => errorReply(401, "no auth"), "API キーが無効"],
    ["サーバーエラー", () => errorReply(500, `bad ${apiKey}`), "***"],
    ["想定外の形", () => Response.json({}), "読み取れません"],
  ])("%s は理由を伝え、API キーを含めない", async (_name, reply, reason) => {
    const { body, status, tool } = await load(reply)
    expect(status).toBe(502)
    expect(tool.isError).toBe(true)
    for (const text of [body.error, JSON.stringify(tool.content)]) {
      expect(text).toContain(reason)
      expect(text).not.toContain(apiKey)
    }
  })
})

describe("残高の取り直し", () => {
  test.each(["成功", "失敗"])(
    "先に始めた取得が後から%sしても、新しい残高を上書きしない",
    async (result) => {
      const applyLatest = createLatest()
      const applied: unknown[] = []
      const apply = (value: unknown) => applied.push(value)
      const old = Promise.withResolvers<string>()

      const first = applyLatest(old.promise, apply, apply)
      await applyLatest(Promise.resolve("新しい残高"), apply, apply)
      if (result === "成功") old.resolve("古い残高")
      else old.reject(new Error("古いエラー"))
      await first

      expect(applied).toEqual(["新しい残高"])
    },
  )

  test("最新の取得の失敗は伝える", async () => {
    const errors: unknown[] = []
    const error = new Error("down")
    await createLatest()(
      Promise.reject(error),
      () => {},
      (reason) => errors.push(reason),
    )
    expect(errors).toEqual([error])
  })
})

describe("残高の表示", () => {
  test("金額はドルの小数 2 桁にする", () => {
    expect([4.953, 1234.5, 0].map(formatUsd)).toEqual([
      "$4.95",
      "$1,234.50",
      "$0.00",
    ])
  })

  const now = Date.parse("2030-01-01T00:00:00Z")
  test.each([
    ["2030-01-31T00:00:00Z", "残り 30 日", false],
    ["2030-01-15T00:00:00.001Z", "残り 14 日", false],
    ["2030-01-15T00:00:00Z", "残り 14 日", true],
    ["2030-01-01T12:00:00Z", "残り 1 日未満", true],
    ["2029-12-31T00:00:00Z", "期限切れ", true],
  ])("期限 %s は「%s」と示す", (expiresAt, note, soon) => {
    expect(describeExpiry(expiresAt, now)).toMatchObject({ note, soon })
  })

  test("期限がなければ残り日数を出さない", () => {
    expect(describeExpiry(null, now)).toEqual({ date: "期限なし", soon: false })
  })
})
