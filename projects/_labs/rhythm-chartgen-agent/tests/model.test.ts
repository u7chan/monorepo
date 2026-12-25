import { expect, test, spyOn } from "bun:test"
import { requestContext, piDriver } from "../src/model/pi"
import { efforts, parseEffort, runModel, type Driver } from "../src/model/run"
import { features } from "../src/model/trial"
import { phraseOf, every } from "./helpers"

const { chart, phrase } = phraseOf(every(100, "DJF"))
const signal = new AbortController().signal

test("作業パス、既定の指示、元イベント ID をモデルに渡さない", () => {
  const context = requestContext(
    [
      { role: "system", content: process.cwd(), timestamp: 0 },
      { role: "user", content: JSON.stringify(features(phrase)), timestamp: 1 },
    ],
    [],
  )
  expect(context.messages).toHaveLength(1)
  expect(context.tools).toEqual([])
  expect(JSON.stringify(context)).not.toContain(process.cwd())
  expect(JSON.stringify(context)).not.toContain("e0001")
})

function single(lanes: string): Driver {
  return async (_, __, ___, begin, usage) => {
    begin()
    usage(123, 45)
    return JSON.stringify({
      intent: "交互",
      lanes: Object.fromEntries(lanes.split(" ").entries()),
    })
  }
}

test("C は単発で提出し、D だけがスキルを追加する", async () => {
  const c = await runModel("C", chart, phrase, single("F K D"), signal)
  const d = await runModel("D", chart, phrase, single("D D J"), signal)
  expect(c.record).toMatchObject({
    calls: 1,
    inputTokens: 123,
    outputTokens: 45,
    skillHash: null,
    status: "accepted",
  })
  expect(c.candidate?.report.ok).toBe(true)
  expect(d.record.skillHash).toHaveLength(64)
  expect(d.record).toMatchObject({
    calls: 1,
    status: "invalid",
    corrections: 0,
  })
  expect(d.candidate).toBeUndefined()
  expect(d.record.attempts[0]?.violations[0]).toMatchObject({
    code: "same-key-gap",
  })
})

test("壊れた JSON と打鍵数の異なる提出を採用しない", async () => {
  for (const driver of [
    single("D J"),
    single("DJ F D"),
    async () => "not JSON",
  ]) {
    const result = await runModel("C", chart, phrase, driver, signal)
    expect(result.candidate).toBeUndefined()
    expect(result.record.status).toBe("invalid")
  }
})

test("E は検査の後に修正でき、合格した最新の試作だけを提出できる", async () => {
  const original = structuredClone(chart)
  const { candidate, record } = await runModel(
    "E",
    chart,
    phrase,
    async (t, _, __, begin) => {
      begin()
      t.propose("縦連", [{ slots: [0, 2], pattern: "jack", start: "F" }])
      expect(t.submit(1)).toBe(false)
      begin()
      t.propose("交互", [
        { slots: [0, 2], pattern: "trill", start: "F", partner: "K" },
      ])
      expect(t.submit(1)).toBe(false)
      t.submit(2)
      return ""
    },
    signal,
  )
  expect(candidate?.report.ok).toBe(true)
  expect(record.attempts[0]?.violations).toHaveLength(2)
  expect(record.attempts[1]?.violations).toEqual([])
  expect(record.corrections).toBe(1)
  expect(chart).toEqual(original)
})

test("上限到達時は未提出の試作を保存しない", async () => {
  const { candidate, record } = await runModel(
    "E",
    chart,
    phrase,
    async (t, _, __, begin) => {
      t.propose("そのまま", [{ slots: [0, 2], pattern: "keep" }])
      for (let i = 0; i < 11; i++) begin()
      return ""
    },
    signal,
  )
  expect(record).toMatchObject({
    calls: 10,
    status: "limit",
    inputTokens: null,
  })
  expect(candidate).toBeUndefined()
})

test("未設定、中断、通信失敗の記録を分ける", async () => {
  const cancel = new AbortController()
  const missing = await runModel("C", chart, phrase, null, signal)
  const failed = await runModel(
    "C",
    chart,
    phrase,
    async () => {
      throw new Error("private")
    },
    signal,
  )
  const interrupted = await runModel(
    "C",
    chart,
    phrase,
    async () => {
      cancel.abort()
      return ""
    },
    cancel.signal,
  )
  expect(missing.record.status).toBe("unconfigured")
  expect(failed.record.status).toBe("failed")
  expect(JSON.stringify(failed)).not.toContain("private")
  expect(interrupted.record.status).toBe("interrupted")
})

test("Pi の送信直前に既定プロンプトがなく、E のみ専用ツールを持つ", async () => {
  const key = process.env.OPENCODE_API_KEY
  const bodies: string[] = []
  const client: {
    fetch: (url: string, options?: RequestInit) => Promise<Response>
  } = globalThis
  const mock = spyOn(client, "fetch").mockImplementation(async (_, options) => {
    bodies.push(String(options?.body))
    return new Response("unavailable", { status: 503 })
  })
  try {
    process.env.OPENCODE_API_KEY = "test"
    for (const effort of efforts) {
      for (const method of ["C", "D", "E"] as const) {
        const { record } = await runModel(
          method,
          chart,
          phrase,
          piDriver,
          signal,
          effort,
        )
        expect(record.effort).toBe(effort)
      }
    }
  } finally {
    mock.mockRestore()
    if (key === undefined) delete process.env.OPENCODE_API_KEY
    else process.env.OPENCODE_API_KEY = key
  }
  expect(bodies).toHaveLength(3 * efforts.length)
  for (const [index, body] of bodies.entries()) {
    const payload = JSON.parse(body)
    const effort = efforts[Math.floor(index / 3)]
    expect(payload.thinking.type).toBe(
      effort === "none" ? "disabled" : "enabled",
    )
    expect(payload.reasoning_effort).toBe(
      effort === "none" ? undefined : effort,
    )
    expect(payload.messages[0].content).toBe("4鍵の配置を設計する。")
    expect(body).not.toContain(process.cwd())
    expect(body).not.toContain("e0001")
    expect(
      payload.tools?.map(
        (t: { function: { name: string } }) => t.function.name,
      ) ?? [],
    ).toEqual(index % 3 === 2 ? ["phrase", "trial", "submit"] : [])
  }
})

test("Effort の既定値は high、None と off は推論無効、未対応の指定は拒否する", () => {
  expect(parseEffort()).toBe("high")
  expect(parseEffort("None")).toBe("none")
  expect(parseEffort("off")).toBe("none")
  expect(() => parseEffort("medium")).toThrow("--effort")
})

test("C・D は全体を囲むフェンスだけを許し、解析失敗と意図の欠落を区別する", async () => {
  const json = JSON.stringify({
    intent: "交互",
    lanes: { 0: "F", 1: "K", 2: "D" },
  })
  const fence = "```"
  for (const method of ["C", "D"] as const) {
    for (const label of ["", "json", "JSON"]) {
      const answer = fence + label + "\r\n" + json + "\r\n" + fence
      const { record } = await runModel(
        method,
        chart,
        phrase,
        async () => answer,
        signal,
      )
      expect(record.status).toBe("accepted")
    }
    for (const answer of [
      "壊れたJSON",
      "説明\n" + fence + "json\n" + json + "\n" + fence,
      fence + "\n" + json + "\n" + fence + "\n追記",
    ]) {
      const { record } = await runModel(
        method,
        chart,
        phrase,
        async () => answer,
        signal,
      )
      expect(record.attempts[0]?.violations).toEqual([{ code: "invalid-json" }])
    }
    const missing = await runModel(
      method,
      chart,
      phrase,
      async () => "{}",
      signal,
    )
    expect(missing.record.attempts[0]?.violations[0]).toMatchObject({
      code: "invalid-plan",
    })
  }
})

test("Pi の出力上限、認証失敗、プロバイダー障害を区別し、エラー本文を残さない", async () => {
  const key = process.env.OPENCODE_API_KEY
  const client: {
    fetch: (url: string, options?: RequestInit) => Promise<Response>
  } = globalThis
  let status = 200
  const mock = spyOn(client, "fetch").mockImplementation(async () => {
    if (status !== 200) return new Response("private", { status })
    const chunk = {
      id: "test",
      object: "chat.completion.chunk",
      model: "deepseek-v4.1-flash",
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: "{" },
          finish_reason: "length",
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 8192,
        total_tokens: 8292,
      },
    }
    return new Response(
      "data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } },
    )
  })
  try {
    process.env.OPENCODE_API_KEY = "test"
    for (const method of ["C", "D", "E"] as const) {
      const result = await runModel(method, chart, phrase, piDriver, signal)
      expect(result.record).toMatchObject({
        status: "output-limit",
        calls: 1,
        attempts: [],
      })
      expect(result.candidate).toBeUndefined()
    }
    for (const [http, code] of [
      [401, "auth"],
      [503, "provider"],
    ] as const) {
      status = http
      const result = await runModel("C", chart, phrase, piDriver, signal)
      expect(result.record).toMatchObject({
        status: "failed",
        failureCode: code,
      })
      expect(JSON.stringify(result)).not.toContain("private")
    }
  } finally {
    mock.mockRestore()
    if (key === undefined) delete process.env.OPENCODE_API_KEY
    else process.env.OPENCODE_API_KEY = key
  }
})
