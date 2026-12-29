import { beforeEach, describe, expect, test } from "bun:test"
import { PromptError, type Reply } from "../src/agent-api/agent-api"
import type { SessionKey } from "../src/controller/controller"
import {
  Bot,
  type Incoming,
  parseMention,
  type Thread,
} from "../src/discord/bot"
import { split } from "../src/discord/split"
import { DiscordStore } from "../src/discord/store"

const guildId = "guild"
const alice = "1001"
const bob = "1002"

let calls: { key: SessionKey; text: string }[]
let respond: (text: string) => Promise<Reply>
let threads: Map<string, string[]>
let bot: Bot

function thread(id: string): Thread {
  const sent = threads.get(id) ?? []
  threads.set(id, sent)
  return {
    id,
    send: async (text) => void sent.push(text),
    typing: async () => {},
  }
}

function message(options: Partial<Incoming>): Incoming {
  return {
    authorId: alice,
    fromBot: false,
    guildId,
    text: "hello",
    mentionsBot: true,
    thread: null,
    startThread: async () => thread(`thread-${threads.size + 1}`),
    ...options,
  }
}

beforeEach(() => {
  calls = []
  threads = new Map()
  respond = async (text) => ({
    text: `re: ${text}`,
    truncated: false,
    tokens: 1,
  })
  bot = new Bot({
    api: {
      prompt: (key, text) => {
        calls.push({ key, text })
        return respond(text)
      },
    },
    store: new DiscordStore(":memory:"),
    guildId,
    allowedUsers: new Set([alice, bob]),
  })
})

test("メンションでスレッドを作り、続きは同じ session で受ける", async () => {
  await bot.handle(message({ text: "first" }))
  await bot.handle(
    message({ text: "second", mentionsBot: false, thread: thread("thread-1") }),
  )
  expect(threads.get("thread-1")).toEqual(["re: first", "re: second"])
  expect(calls[0]?.key).toEqual(calls[1]?.key as SessionKey)
})

test("スレッドが違えば session も違い、user は同じ", async () => {
  await bot.handle(message({}))
  await bot.handle(message({}))
  expect(calls[0]?.key.userId).toBe(calls[1]?.key.userId as string)
  expect(calls[0]?.key.sessionId).not.toBe(calls[1]?.key.sessionId as string)
})

test("内部の ID に、Discord の ID を使わない", async () => {
  await bot.handle(message({}))
  expect(JSON.stringify(calls[0]?.key)).not.toContain(alice)
})

describe("受け付けない投稿", () => {
  test("他人のスレッドへの書き込みは、許可された人でも無視する", async () => {
    await bot.handle(message({}))
    for (const mentionsBot of [true, false])
      await bot.handle(
        message({ authorId: bob, mentionsBot, thread: thread("thread-1") }),
      )
    expect(calls).toHaveLength(1)
    expect(threads.get("thread-1")).toHaveLength(1)
  })

  test.each<[string, Partial<Incoming>]>([
    ["許可リストにない人", { authorId: "9999" }],
    ["別のサーバー", { guildId: "other" }],
    ["DM", { guildId: null }],
    ["Bot", { fromBot: true }],
    ["メンションなし", { mentionsBot: false }],
    ["本文なし", { text: "  " }],
    [
      "Bot が作っていないスレッド",
      {
        get thread() {
          return thread("other")
        },
      },
    ],
  ])("%s", async (_, options) => {
    await bot.handle(message(options))
    expect(calls).toEqual([])
    expect([...threads.values()].flat()).toEqual([])
  })
})

test("遅れて届いた返答も、依頼を受けたスレッドへ返す", async () => {
  respond = async (text) => {
    await Bun.sleep(text === "slow" ? 20 : 1)
    return { text: `re: ${text}`, truncated: false, tokens: 1 }
  }
  await Promise.all([
    bot.handle(message({ text: "slow", startThread: async () => thread("a") })),
    bot.handle(
      message({
        authorId: bob,
        text: "fast",
        startThread: async () => thread("b"),
      }),
    ),
  ])
  expect(threads.get("a")).toEqual(["re: slow"])
  expect(threads.get("b")).toEqual(["re: fast"])
})

test("失敗したら、内部の詳細を出さずに伝える", async () => {
  respond = async () => {
    throw new PromptError("llm", "secret detail")
  }
  await bot.handle(message({}))
  expect(threads.get("thread-1")?.[0]).toContain("失敗しました")
  expect(threads.get("thread-1")?.[0]).not.toContain("secret detail")
})

describe("メンションの判定", () => {
  test.each(["<@1>", "<@!1>", "<@&2>"])("%s は Bot 宛て", (mention) => {
    expect(parseMention(`${mention} やあ`, "1", "2")).toEqual({
      text: " やあ",
      mentionsBot: true,
    })
  })

  test.each(["<@3>", "<@&3>", "<@&1>", "<@2>", "やあ"])(
    "%s は Bot 宛てではない",
    (content) => {
      expect(parseMention(content, "1", "2")).toEqual({
        text: content,
        mentionsBot: false,
      })
    },
  )
})

describe("返答の分割", () => {
  test("短ければそのまま、空なら送らない", () => {
    expect(split("short")).toEqual(["short"])
    expect(split(" \n")).toEqual([])
  })

  test("上限を超えず、内容を落とさない", () => {
    const lines = Array.from({ length: 500 }, (_, n) => `line ${n}`)
    const parts = split(lines.join("\n"))
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every((part) => part.length <= 2000)).toBe(true)
    expect(parts.join("\n").split("\n")).toEqual(lines)
  })

  test("改行のない長文と絵文字も壊さない", () => {
    const text = "あ" + "😀".repeat(3000)
    const parts = split(text)
    expect(parts.every((part) => part.length <= 2000)).toBe(true)
    expect(parts.join("")).toBe(text)
  })

  test("コードブロックの途中で分けたら、それぞれを閉じる", () => {
    const code = Array.from({ length: 400 }, (_, n) => `const v${n} = ${n}`)
    const parts = split(`before\n\`\`\`ts\n${code.join("\n")}\n\`\`\`\nafter`)
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(2000)
      expect((part.match(/^```/gm) ?? []).length % 2).toBe(0)
    }
    expect(parts[1]).toStartWith("```ts\n")
    for (const line of code) expect(parts.join("\n")).toContain(line)
  })
})
