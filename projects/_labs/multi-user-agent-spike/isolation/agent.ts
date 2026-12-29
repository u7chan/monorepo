import { expect, test } from "bun:test"
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai"
import { AgentApi } from "../src/agent-api/agent-api"
import { ControllerClient } from "../src/agent-api/controller-client"
import { SessionStore } from "../src/agent-api/store"
import { Server, token } from "./support/harness"

const rounds = 5

test("A と B を並行して動かしても、履歴・ツール結果・返信が混ざらない", async () => {
  const server = new Server()
  const faux = fauxProvider()
  const contexts: string[] = []
  const respond: FauxResponseStep = async (context) => {
    const text = JSON.stringify(context)
    contexts.push(text)
    await Bun.sleep(Math.random() * 50)
    const owner = text.includes("marker-user-a") ? "user-a" : "user-b"
    const last = context.messages.at(-1)
    if (last?.role !== "toolResult")
      return fauxAssistantMessage(
        fauxToolCall("bash", {
          command: `echo out-${owner} >> log; sleep 0.$((RANDOM % 3)); cat log`,
        }),
        { stopReason: "toolUse" },
      )
    return fauxAssistantMessage(
      last.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join(""),
    )
  }
  faux.setResponses(Array.from({ length: rounds * 4 }, () => respond))
  const models = createModels()
  models.setProvider(faux.provider)
  const model = faux.getModel()

  try {
    await server.start()
    const api = new AgentApi({
      store: new SessionStore(":memory:"),
      sandbox: new ControllerClient(server.socket, token),
      agent: {
        id: "test",
        systemPrompt: "test",
        provider: model.provider,
        model: model.id,
      },
      getModel: (provider, id) => models.getModel(provider, id),
      streamFn: models.streamSimple.bind(models),
    })
    const talk = async (userId: string, other: string) => {
      for (let round = 1; round <= rounds; round++) {
        const { text } = await api.prompt(
          { userId, sessionId: `session-of-${userId}` },
          `marker-${userId} ${round}`,
        )
        expect(text.match(new RegExp(`out-${userId}`, "g"))).toHaveLength(round)
        expect(text).not.toContain(other)
      }
    }
    await Promise.all([talk("user-a", "user-b"), talk("user-b", "user-a")])
    expect(contexts).toHaveLength(rounds * 4)
    for (const context of contexts)
      expect(context.includes("user-a") && context.includes("user-b")).toBe(
        false,
      )
  } finally {
    await server.stop()
  }
})
