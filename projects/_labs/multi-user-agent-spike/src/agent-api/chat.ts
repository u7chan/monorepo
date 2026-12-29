import { mkdirSync } from "node:fs"
import { createAgentApi } from "./create"

const [userId, sessionId] = process.argv.slice(2)
if (!userId || !sessionId)
  throw new Error("usage: bun run chat <user_id> <session_id>")

process.umask(0o077)
const dataDir = process.env.DATA_DIR || "./data"
mkdirSync(dataDir, { recursive: true })
const { api } = createAgentApi(dataDir)

process.stdout.write("> ")
for await (const line of console) {
  if (line.trim()) {
    try {
      const reply = await api.prompt({ userId, sessionId }, line, {
        progress: ({ command }) => command && console.log(`$ ${command}`),
        notice: (text) => console.log(`[お知らせ] ${text}`),
      })
      console.log(reply.text)
      if (reply.truncated) console.log("[手順の上限で打ち切りました]")
    } catch (error) {
      console.log(`[失敗] ${error instanceof Error ? error.message : error}`)
    }
  }
  process.stdout.write("> ")
}
