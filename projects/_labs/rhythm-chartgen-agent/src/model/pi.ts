import {
  type Message,
  InMemoryCredentialStore,
  InMemoryModelsStore,
} from "@earendil-works/pi-ai"
import {
  defineTool,
  createAgentSession,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  DefaultResourceLoader,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import { type Driver, ModelFailure, maxTokens, modelId, provider } from "./run"
import type { Trial } from "./trial"

function tools(trial: Trial): ToolDefinition[] {
  const reply = (data: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    details: {},
  })
  return [
    defineTool({
      name: "phrase",
      label: "区間",
      description: "区間の打鍵情報を取得",
      parameters: Type.Object({}),
      execute: async () => reply(trial.input),
    }),
    defineTool({
      name: "trial",
      label: "試作",
      description:
        '配置を試作し検査。segments は番号順で slots は両端を含む。例 [{"slots":[0,2],"pattern":"lanes","lanes":"D J FK"},{"slots":[3,6],"pattern":"trill","start":"F","partner":"J"}]。stairs は start と direction (right/left)、alternate は start を指定。未指定区間は元のまま。',
      parameters: Type.Object({
        intent: Type.String(),
        segments: Type.Array(
          Type.Object({
            slots: Type.Array(Type.Integer()),
            pattern: Type.String(),
            lanes: Type.Optional(Type.String()),
            start: Type.Optional(Type.String()),
            partner: Type.Optional(Type.String()),
            direction: Type.Optional(Type.String()),
          }),
        ),
      }),
      execute: async (_, args) =>
        reply(trial.propose(args.intent, args.segments)),
    }),
    defineTool({
      name: "submit",
      label: "提出",
      description: "合格した最新の試作番号を提出して終了",
      parameters: Type.Object({ id: Type.Integer() }),
      execute: async (_, args) => reply({ accepted: trial.submit(args.id) }),
    }),
  ]
}

export const piDriver: Driver = async (
  trial,
  prompt,
  signal,
  begin,
  usage,
  effort,
) => {
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsStore: new InMemoryModelsStore(),
    modelsPath: null,
    refreshOnCreate: false,
  })
  const model = modelRuntime.getModel(provider, modelId)
  if (!model) throw new ModelFailure("model-unavailable")
  const settingsManager = SettingsManager.inMemory({
    retry: { enabled: false },
    compaction: { enabled: false },
  })
  const resourceLoader = new DefaultResourceLoader({
    cwd: "/",
    agentDir: "/",
    settingsManager,
    noExtensions: true,
    noContextFiles: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
  })
  const customTools = trial.method === "E" ? tools(trial) : []
  const { session } = await createAgentSession({
    modelRuntime,
    model,
    settingsManager,
    resourceLoader,
    cwd: "/",
    agentDir: "/",
    sessionManager: SessionManager.inMemory("/"),
    thinkingLevel: effort === "none" ? "off" : effort,
    tools: customTools.map((t) => t.name),
    customTools,
  })
  let httpStatus = 0
  const abort = () => void session.abort()
  try {
    signal.throwIfAborted()
    signal.addEventListener("abort", abort, { once: true })
    session.agent.streamFunction = (_, context, options) => {
      begin()
      httpStatus = 0
      return modelRuntime.streamSimple(
        model,
        requestContext(context.messages, customTools),
        {
          sessionId: options?.sessionId,
          signal,
          reasoning: effort === "none" ? undefined : effort,
          maxRetries: 0,
          maxTokens,
          onResponse({ status }) {
            httpStatus = status
          },
          onPayload(payload) {
            if (JSON.stringify(payload).includes(process.cwd()))
              throw new Error("unexpected path")
            if (effort !== "none") return payload
            // このモデルは SDK の off 指定だけでは thinking が省略され、サービスの既定値が使われる。
            return { ...(payload as object), thinking: { type: "disabled" } }
          },
        },
      )
    }
    session.subscribe((event) => {
      if (event.type === "message_end" && event.message.role === "assistant") {
        const u = event.message.usage
        usage(u.input + u.cacheRead + u.cacheWrite, u.output)
      }
    })
    await session.prompt(prompt)
    const last = session.messages.at(-1)
    if (trial.accepted) return ""
    if (last?.role === "assistant" && last.stopReason === "length")
      throw new ModelFailure("output-limit")
    if (last?.role !== "assistant" || last.stopReason !== "stop") {
      if (httpStatus === 401 || httpStatus === 403)
        throw new ModelFailure("auth")
      throw new ModelFailure(httpStatus >= 400 ? "provider" : "inference")
    }
    return last.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("")
  } finally {
    signal.removeEventListener("abort", abort)
    session.dispose()
  }
}

// SDK の既定メッセージには作業ディレクトリが入るため、送信する指示とツールをここで限定する。
export function requestContext(
  messages: readonly Message[],
  customTools: ToolDefinition[],
) {
  return {
    systemPrompt: "4鍵の配置を設計する。",
    messages: messages.filter((m) => m.role !== "system"),
    tools: customTools.map(({ name, description, parameters }) => ({
      name,
      description,
      parameters,
    })),
  }
}
