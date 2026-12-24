import { Hono } from "hono"
import type { Library } from "./library"

export function createApp(library: Library) {
  return new Hono()
    .get("/api/songs", async (c) => c.json(await library.list()))
    .get("/songs/:id/:name", async (c) => {
      const { id, name } = c.req.param()
      const file = await library.file(id, name)
      if (!file) return c.notFound()
      // 譜面を作り直した直後に、古い JSON がブラウザのキャッシュから返らないようにする
      return new Response(file, { headers: { "cache-control": "no-cache" } })
    })
}
