import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { AgentApi } from "./agent-api"
import { defaultAgent } from "./agent-definition"
import { ControllerClient } from "./controller-client"
import { createLlm, provider } from "./llm"
import { SessionStore } from "./store"

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

const [userId, sessionId] = process.argv.slice(2)
if (!userId || !sessionId)
  throw new Error("usage: bun run chat <user_id> <session_id>")

process.umask(0o077)
const dataDir = process.env.DATA_DIR || "./data"
mkdirSync(dataDir, { recursive: true })
const model = required("LLM_MODEL")
const api = new AgentApi({
  store: new SessionStore(join(dataDir, "agent-api.sqlite")),
  sandbox: new ControllerClient(
    join(dataDir, "controller.sock"),
    required("CONTROLLER_TOKEN"),
  ),
  agent: defaultAgent(provider, model),
  ...createLlm({
    baseUrl: required("LLM_BASE_URL"),
    apiKey: process.env.LLM_API_KEY || "none",
    model,
  }),
})

process.stdout.write("> ")
for await (const line of console) {
  if (line.trim()) {
    try {
      const reply = await api.prompt({ userId, sessionId }, line)
      console.log(reply.text)
      if (reply.truncated) console.log("[手順の上限で打ち切りました]")
    } catch (error) {
      console.log(`[失敗] ${error instanceof Error ? error.message : error}`)
    }
  }
  process.stdout.write("> ")
}
