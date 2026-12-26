import { openCode } from "./server/arrange"
import { access, constants } from "node:fs/promises"
import { resolve } from "node:path"
import page from "./client/index.html"
import { createApp } from "./server/app"
import { createLibrary, MAX_AUDIO_BYTES } from "./server/library"

const songsDir = resolve(
  process.env.SONGS_DIR ?? resolve(import.meta.dir, "../../songs"),
)

const key = process.env.OPENCODE_API_KEY?.trim()
const server = Bun.serve({
  hostname: process.env.HOST ?? "127.0.0.1",
  port: process.env.PORT ?? 3000,
  // 音声アップロードと数秒〜数十秒かかる librosa 解析で接続が切れないようにする
  maxRequestBodySize: MAX_AUDIO_BYTES + 10 * 1024 * 1024,
  idleTimeout: 180,
  routes: { "/": page },
  fetch: createApp(createLibrary(songsDir), key ? openCode(key) : undefined)
    .fetch,
})

console.log(`Simulator: ${server.url}`)
console.log(`Songs: ${songsDir}`)

access(songsDir, constants.W_OK).catch((error: NodeJS.ErrnoException) => {
  if (
    error.code === "EROFS" ||
    error.code === "EACCES" ||
    error.code === "EPERM"
  ) {
    console.warn(
      `Warning: ${songsDir} is not writable (${error.code}); song import/rebuild/delete will fail.`,
    )
  }
})
