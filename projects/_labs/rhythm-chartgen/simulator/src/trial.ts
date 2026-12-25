import { join } from "node:path"
import page from "./client/trial.html"
import { createLibrary } from "./server/library"
import { loadPairs } from "./server/pairs"

const root = process.env.TRIAL_DIR
if (!root) throw new Error("TRIAL_DIR に試遊フォルダを指定してください")
const library = createLibrary(join(root, "songs"))
const pairs = await loadPairs(
  library,
  await Bun.file(join(root, "pairs.json")).json(),
)
const ids = new Set(pairs.flatMap(({ left, right }) => [left.id, right.id]))
const server = Bun.serve({
  hostname: process.env.HOST ?? "127.0.0.1",
  port: process.env.PORT ?? 3100,
  routes: { "/": page, "/api/pairs": () => Response.json(pairs) },
  async fetch(request) {
    const [, id, name] =
      new URL(request.url).pathname.match(/^\/songs\/(\d+-\d+)\/([^/]+)$/) ?? []
    if (id && name && ids.has(id)) {
      const file = await library.file(id, name)
      if (file)
        return new Response(file, { headers: { "cache-control": "no-store" } })
    }
    return new Response(null, { status: 404 })
  },
})
console.log("Trial", server.url.href)
