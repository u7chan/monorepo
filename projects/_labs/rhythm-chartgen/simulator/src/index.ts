import { resolve } from "node:path"
import page from "./client/index.html"
import { createApp } from "./server/app"
import { createLibrary } from "./server/library"

const songsDir = resolve(
  process.env.SONGS_DIR ?? resolve(import.meta.dir, "../../songs"),
)

const server = Bun.serve({
  hostname: process.env.HOST ?? "127.0.0.1",
  port: process.env.PORT ?? 3000,
  routes: { "/": page },
  fetch: createApp(createLibrary(songsDir)).fetch,
})

console.log(`Simulator: ${server.url}`)
console.log(`Songs: ${songsDir}`)
