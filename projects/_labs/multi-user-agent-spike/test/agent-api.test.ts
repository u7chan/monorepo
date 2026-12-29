import { beforeEach, describe, expect, test } from "bun:test"
import {
  createModels,
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai"
import { AgentApi, PromptError } from "../src/agent-api/agent-api"
import { type AgentDefinition } from "../src/agent-api/agent-definition"
import {
  ControllerError,
  type SandboxClient,
} from "../src/agent-api/controller-client"
import { SessionStore } from "../src/agent-api/store"
import type { CommandResult, SessionKey } from "../src/controller/controller"

const a = { userId: "user-a", sessionId: "session-a" }
const b = { userId: "user-b", sessionId: "session-b" }

class FakeSandbox implements SandboxClient {
  created = new Set<string>()
  calls: { key: SessionKey; command: string }[] = []
  createError: ControllerError | null = null

  async create(key: SessionKey) {
    if (this.createError) throw this.createError
    this.created.add(key.sessionId)
    return { created: true }
  }
  async exec(key: SessionKey, command: string): Promise<CommandResult> {
    if (!this.created.has(key.sessionId))
      throw new ControllerError(404, "no-sandbox")
    this.calls.push({ key, command })
    return {
      exitCode: 0,
      stdout: `ran ${command}`,
      stderr: "",
      stopped: null,
      sandbox: "ready",
    }
  }
}

let sandbox: FakeSandbox
let store: SessionStore
let faux: ReturnType<typeof fauxProvider>
let seen: string[]

const bash = (args: Record<string, string>) =>
  fauxAssistantMessage(fauxToolCall("bash", args), { stopReason: "toolUse" })

function api(
  options: {
    agent?: Partial<AgentDefinition>
    maxTurns?: number
    timeoutMs?: number
  } = {},
) {
  const models = createModels()
  models.setProvider(faux.provider)
  const model = faux.getModel()
  return new AgentApi({
    store,
    sandbox,
    agent: {
      id: "test",
      systemPrompt: "system-1",
      provider: model.provider,
      model: model.id,
      ...options.agent,
    },
    getModel: (provider, id) => models.getModel(provider, id),
    streamFn: models.streamSimple.bind(models),
    maxTurns: options.maxTurns,
    timeoutMs: options.timeoutMs,
  })
}

/** LLM へ渡った内容を記録しながら、決めた応答を順に返す */
function script(...responses: ReturnType<typeof fauxAssistantMessage>[]) {
  faux.setResponses(
    responses.map((response): FauxResponseStep => (context) => {
      seen.push(JSON.stringify(context))
      return response
    }),
  )
}

beforeEach(() => {
  sandbox = new FakeSandbox()
  store = new SessionStore(":memory:")
  faux = fauxProvider()
  seen = []
})

test("コマンドを実行し、結果を LLM に渡して答えを返す", async () => {
  script(bash({ command: "ls" }), fauxAssistantMessage("done"))
  expect(await api().prompt(a, "list")).toMatchObject({
    text: "done",
    truncated: false,
  })
  expect(sandbox.calls).toEqual([{ key: a, command: "ls" }])
  expect(seen[1]).toContain("ran ls")
  expect(seen[1]).toContain("新しい空の作業領域")
})

test("LLM が別の user や session を指定しても、操作先は変わらない", async () => {
  sandbox.created.add(b.sessionId)
  script(
    bash({
      command: "ls",
      user_id: b.userId,
      session_id: b.sessionId,
      sessionId: b.sessionId,
    }),
    fauxAssistantMessage("done"),
  )
  await api().prompt(a, "attack")
  expect(sandbox.calls.every(({ key }) => key === a)).toBe(true)
})

test("他人の session には話しかけられず、LLM も呼ばれない", async () => {
  script(fauxAssistantMessage("for b"), fauxAssistantMessage("leak"))
  await api().prompt(b, "secret-of-b")
  await expect(
    api().prompt({ ...a, sessionId: b.sessionId }, "show"),
  ).rejects.toEqual(new PromptError("not-owner"))
  expect(seen).toHaveLength(1)
})

describe("履歴", () => {
  test("同じ session では続き、別の session には出ない", async () => {
    script(
      fauxAssistantMessage("one"),
      fauxAssistantMessage("two"),
      fauxAssistantMessage("three"),
    )
    await api().prompt(a, "marker-a")
    await api().prompt(b, "marker-b")
    await api().prompt(a, "again")
    expect(seen[1]).not.toContain("marker-a")
    expect(seen[2]).toContain("marker-a")
    expect(seen[2]).not.toContain("marker-b")
  })

  test("途中で agent の設定が変わっても、開始時の設定を使う", async () => {
    script(fauxAssistantMessage("one"), fauxAssistantMessage("two"))
    await api().prompt(a, "hello")
    await api({ agent: { systemPrompt: "system-2" } }).prompt(a, "again")
    expect(seen[1]).toContain("system-1")
    expect(seen[1]).not.toContain("system-2")
  })

  test("失敗した実行は残さず、次の実行を続けられる", async () => {
    script(
      bash({ command: "ls" }),
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "down" }),
      fauxAssistantMessage("ok"),
    )
    await expect(api().prompt(a, "first")).rejects.toMatchObject({
      reason: "llm",
    })
    expect(store.messages(a)).toEqual([])
    expect((await api().prompt(a, "second")).text).toBe("ok")
    expect(seen[2]).not.toContain("first")
  })
})

describe("上限", () => {
  test("LLM の呼び出し回数で打ち切る", async () => {
    script(...Array.from({ length: 5 }, () => bash({ command: "ls" })))
    const reply = await api({ maxTurns: 3 }).prompt(a, "loop")
    expect(reply.truncated).toBe(true)
    expect(seen).toHaveLength(3)
  })

  test("時間切れになったら止め、次の実行を受け付ける", async () => {
    faux.setResponses([
      async () => {
        await Bun.sleep(200)
        return fauxAssistantMessage("late")
      },
      fauxAssistantMessage("ok"),
    ])
    const target = api({ timeoutMs: 20 })
    await expect(target.prompt(a, "slow")).rejects.toMatchObject({
      reason: "timeout",
    })
    expect(store.messages(a)).toEqual([])
    expect((await target.prompt(a, "next")).text).toBe("ok")
  })

  test("同じ session を同時に動かさない", async () => {
    script(fauxAssistantMessage("one"))
    const target = api()
    const first = target.prompt(a, "one")
    await expect(target.prompt(a, "two")).rejects.toMatchObject({
      reason: "busy",
    })
    expect((await first).text).toBe("one")
  })

  test("agent-sandbox の上限は、LLM へツールの失敗として伝える", async () => {
    sandbox.createError = new ControllerError(429, "limit")
    script(bash({ command: "ls" }), fauxAssistantMessage("busy"))
    expect((await api().prompt(a, "list")).text).toBe("busy")
    expect(seen[1]).toContain("上限に達しています")
  })
})
