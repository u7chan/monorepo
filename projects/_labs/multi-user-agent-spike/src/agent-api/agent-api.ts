import {
  Agent,
  type AgentMessage,
  type StreamFn,
} from "@earendil-works/pi-agent-core"
import type { Api, Model } from "@earendil-works/pi-ai"
import type { SessionKey } from "../controller/controller"
import type { AgentDefinition } from "./agent-definition"
import { createBashTool } from "./bash-tool"
import type { SandboxClient } from "./controller-client"
import type { SessionStore } from "./store"

export type PromptErrorReason = "not-owner" | "busy" | "timeout" | "llm"

export class PromptError extends Error {
  constructor(
    readonly reason: PromptErrorReason,
    readonly detail?: string,
  ) {
    super(detail ? `${reason}: ${detail}` : reason)
  }
}

export type Reply = {
  text: string
  /** LLM の呼び出し回数の上限で打ち切った */
  truncated: boolean
  tokens: number
}

export type Observer = {
  /** 今していること。command がなければ LLM の応答待ち */
  progress?: (step: { command?: string }) => void
  /** LLM の返答とは別に、利用者へ必ず伝えること */
  notice?: (text: string) => void
}

export type AgentApiOptions = {
  store: SessionStore
  sandbox: SandboxClient
  agent: AgentDefinition
  getModel: (provider: string, model: string) => Model<Api> | undefined
  streamFn: StreamFn
  maxTurns?: number
  timeoutMs?: number
  now?: () => Date
}

const clock = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "full",
  timeStyle: "short",
  timeZone: "Asia/Tokyo",
})

export class AgentApi {
  private readonly running = new Set<string>()

  constructor(private readonly options: AgentApiOptions) {}

  async prompt(
    key: SessionKey,
    text: string,
    observer: Observer = {},
  ): Promise<Reply> {
    const definition = this.options.store.open(key, this.options.agent)
    if (!definition) throw new PromptError("not-owner")
    if (this.running.has(key.sessionId)) throw new PromptError("busy")
    this.running.add(key.sessionId)
    try {
      return await this.run(key, definition, text, observer)
    } finally {
      this.running.delete(key.sessionId)
    }
  }

  private async run(
    key: SessionKey,
    definition: AgentDefinition,
    text: string,
    observer: Observer,
  ): Promise<Reply> {
    const { store, sandbox, getModel, streamFn } = this.options
    const { maxTurns = 20, timeoutMs = 5 * 60_000 } = this.options
    const model = getModel(definition.provider, definition.model)
    if (!model)
      throw new PromptError("llm", `unknown model ${definition.model}`)

    let turns = 0
    let truncated = false
    const added: AgentMessage[] = []
    const agent = new Agent({
      initialState: {
        systemPrompt: definition.systemPrompt,
        model,
        tools: [
          createBashTool(sandbox, key, (notice) => observer.notice?.(notice)),
        ],
        messages: store.messages(key),
      },
      streamFn,
      sessionId: key.sessionId,
      toolExecution: "sequential",
      identity: { attribution: null },
      finishTurn: ({ message }) => {
        turns += 1
        if (turns < maxTurns || message.stopReason !== "toolUse") return
        truncated = true
        return { action: "end" }
      },
    })
    agent.subscribe((event) => {
      if (event.type === "turn_start") observer.progress?.({})
      if (event.type === "tool_execution_start")
        observer.progress?.({ command: String(event.args?.command ?? "") })
      if (event.type === "message_end" && event.message.role !== "system")
        added.push(event.message)
    })

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      agent.abort()
    }, timeoutMs)
    try {
      await agent.prompt(
        `[現在の日本時間: ${clock.format(this.options.now?.() ?? new Date())}]\n${text}`,
      )
    } finally {
      clearTimeout(timer)
    }

    const answers = added.filter((message) => message.role === "assistant")
    const last = answers.at(-1)
    if (timedOut) throw new PromptError("timeout")
    if (!last || last.stopReason === "error" || last.stopReason === "aborted")
      throw new PromptError("llm", last?.errorMessage)

    // 失敗した実行は保存しない。結果のないツール呼び出しが履歴に残ると、以後の要求を拒む LLM がある。
    store.append(key, added)
    return {
      text: last.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join(""),
      truncated,
      tokens: answers.reduce(
        (sum, message) => sum + message.usage.totalTokens,
        0,
      ),
    }
  }
}
