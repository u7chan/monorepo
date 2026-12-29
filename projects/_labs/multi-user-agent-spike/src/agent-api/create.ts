import { join } from "node:path"
import { AgentApi } from "./agent-api"
import { defaultAgent } from "./agent-definition"
import { ControllerClient } from "./controller-client"
import { required } from "./env"
import { createLlm, provider } from "./llm"
import { SessionStore } from "./store"

export function createAgentApi(dataDir: string) {
  const model = required("LLM_MODEL")
  const controller = new ControllerClient(
    process.env.CONTROLLER_SOCKET || join(dataDir, "controller.sock"),
    required("CONTROLLER_TOKEN"),
  )
  const api = new AgentApi({
    store: new SessionStore(join(dataDir, "agent-api.sqlite")),
    sandbox: controller,
    agent: defaultAgent(provider, model),
    ...createLlm({
      baseUrl: required("LLM_BASE_URL"),
      apiKey: process.env.LLM_API_KEY || "none",
      model,
    }),
  })
  return { api, controller, model }
}
