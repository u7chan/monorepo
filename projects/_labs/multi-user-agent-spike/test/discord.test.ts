import { beforeEach, describe, expect, test } from "bun:test"
import {
  type Observer,
  PromptError,
  type Reply,
} from "../src/agent-api/agent-api"
import type { SessionKey } from "../src/controller/controller"
import {
  Bot,
  describeStatus,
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
let respond: (text: string, observer?: Observer) => Promise<Reply>
let log: string[]
let threads: Map<string, string[]>
let bot: Bot

function thread(id: string): Thread {
  const sent = threads.get(id) ?? []
  threads.set(id, sent)
  return {
    id,
    send: async (text) => {
      log.push(`send ${text}`)
      sent.push(text)
      return {
        edit: async (next) => void log.push(`edit ${next}`),
        delete: async () => void sent.splice(sent.indexOf(text), 1),
      }
    },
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
    answer: async (text) => void log.push(`answer ${text}`),
    startThread: async () => thread(`thread-${threads.size + 1}`),
    ...options,
  }
}

beforeEach(() => {
  calls = []
  log = []
  threads = new Map()
  respond = async (text) => ({
    text: `re: ${text}`,
    truncated: false,
    tokens: 1,
  })
  bot = new Bot({
    api: {
      prompt: (key, text, observer) => {
        calls.push({ key, text })
        return respond(text, observer)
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
  test("他人のスレッドへの書き込みは、許可された人でも受けず、メンションなら理由を返す", async () => {
    await bot.handle(message({}))
    const byBob = { authorId: bob, thread: thread("thread-1") }
    await bot.handle(message({ ...byBob, mentionsBot: false }))
    expect(threads.get("thread-1")).toHaveLength(1)
    await bot.handle(message({ ...byBob, mentionsBot: true }))
    expect(threads.get("thread-1")?.at(-1)).toContain("始めた人だけ")
    expect(calls).toHaveLength(1)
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
        mentionsBot: false,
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

describe("失敗の説明", () => {
  test.each<[string, PromptError | Error, string]>([
    ["LLM の認証", new PromptError("llm", "401 secret"), "API キーを確認"],
    ["LLM の混雑", new PromptError("llm", "429 secret"), "数分待って"],
    ["LLM の障害", new PromptError("llm", "503 secret"), "提供元"],
    ["LLM へ未接続", new PromptError("llm", "fetch secret"), "つながりません"],
    ["処理中", new PromptError("busy"), "前の依頼を処理中"],
    ["想定外", new Error("secret"), "内部でエラー"],
  ])("%s", async (_, error, reason) => {
    respond = async () => {
      throw error
    }
    await bot.handle(message({}))
    expect(threads.get("thread-1")?.[0]).toContain(reason)
    expect(threads.get("thread-1")?.[0]).not.toContain("secret")
  })

  test("時間切れなら、最後のコマンドも示す", async () => {
    respond = async (_, observer) => {
      observer?.progress?.({ command: "sleep 999" })
      observer?.progress?.({})
      throw new PromptError("timeout")
    }
    await bot.handle(message({}))
    expect(threads.get("thread-1")?.[0]).toContain("`sleep 999`")
  })
})

test("処理中は状況を 1 つの投稿で示し、終わったら消して返答だけを残す", async () => {
  respond = async (_, observer) => {
    observer?.progress?.({})
    observer?.progress?.({ command: "echo `x`\nls" })
    await Bun.sleep(1700)
    observer?.notice?.("お知らせ")
    return { text: "done", truncated: false, tokens: 1 }
  }
  await bot.handle(message({}))
  expect(log[0]).toMatch(/^send .*(考えています|実行中)/)
  expect(log.join("\n")).toContain("実行中: `echo 'x' …`")
  expect(threads.get("thread-1")).toEqual(["⚠️ お知らせ\ndone"])
})

test("状態の表示", () => {
  const status = {
    own: { used: 1, limit: 2 },
    all: { used: 3, limit: 4 },
    current: { running: false, expiresInMs: 610_000 },
  }
  expect(describeStatus(status, "model", true)).toContain("約 11 分後")
  expect(describeStatus(status, "model", false)).not.toContain("スレッド")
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
