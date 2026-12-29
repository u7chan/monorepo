import { mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { createApp } from "./app"
import { Controller } from "./controller"
import { DockerDriver } from "./docker"
import { limits as defaults } from "./limits"
import { lockSocket, removeStaleSocket } from "./socket"
import { Store } from "./store"

function positiveInteger(name: string, fallback: number) {
  const value = Number(process.env[name] || fallback)
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new Error(`${name} must be a positive integer`)
  return value
}

const limits = {
  ...defaults,
  execMs: positiveInteger("EXEC_TIMEOUT_MS", defaults.execMs),
}
const token = process.env.CONTROLLER_TOKEN ?? ""
if (token.length < 32)
  throw new Error("CONTROLLER_TOKEN must be at least 32 characters")

// 起動後に chmod すると、それまでの間だけ他のユーザーがソケットへ接続できる。
process.umask(0o077)
const dataDir = process.env.DATA_DIR || "./data"
mkdirSync(dataDir, { recursive: true })
const socket = process.env.CONTROLLER_SOCKET || join(dataDir, "controller.sock")
mkdirSync(dirname(socket), { recursive: true })
const lock = lockSocket(socket)

const lifetimeSeconds = positiveInteger("SANDBOX_LIFETIME_SECONDS", 3600)
const driver = new DockerDriver({
  image: process.env.SANDBOX_IMAGE || "agent-sandbox:dev",
  instance: process.env.CONTROLLER_INSTANCE || "default",
  lifetimeSeconds,
  limits,
})
await driver.checkImage()
const controller = new Controller({
  store: new Store(join(dataDir, "controller.sqlite")),
  driver,
  limits,
  idleMs: positiveInteger("SANDBOX_IDLE_MS", 15 * 60_000),
  lifetimeMs: lifetimeSeconds * 1000,
})
await controller.recover()

removeStaleSocket(socket)
Bun.serve({
  unix: socket,
  // 既定の 10 秒では、出力のないコマンドの途中で接続が切れる。
  idleTimeout: Math.ceil(limits.execMs / 1000) + 60,
  maxRequestBodySize: 256 * 1024,
  fetch: createApp(controller, token, limits).fetch,
})

let sweeping = false
setInterval(
  async () => {
    if (sweeping) return
    sweeping = true
    try {
      await controller.sweep()
    } catch (error) {
      console.error(error)
    } finally {
      sweeping = false
    }
  },
  positiveInteger("SWEEP_INTERVAL_MS", 10_000),
)
process.on("exit", () => lock.close())
console.log("agent-sandbox-controller is ready")
