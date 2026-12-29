import { createHash, timingSafeEqual } from "node:crypto"
import { Hono } from "hono"
import {
  type Controller,
  type Reason,
  Rejected,
  type SessionKey,
} from "./controller"
import type { Limits } from "./limits"

const statuses = {
  "not-owner": 403,
  "no-sandbox": 404,
  busy: 409,
  limit: 429,
} as const satisfies Record<Reason, number>

class Invalid extends Error {}

function digest(value: string) {
  return createHash("sha256").update(value).digest()
}

async function body(request: Request, allowed: string[]) {
  const value: unknown = await request.json().catch(() => null)
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Invalid("body must be a JSON object")
  const unknown = Object.keys(value).find((name) => !allowed.includes(name))
  if (unknown !== undefined) throw new Invalid(`unknown field: ${unknown}`)
  return value as Record<string, unknown>
}

function sessionKey(value: Record<string, unknown>): SessionKey {
  const id = (name: string) => {
    const field = value[name]
    if (typeof field !== "string" || !/^[a-zA-Z0-9][\w-]{0,63}$/.test(field))
      throw new Invalid(`invalid ${name}`)
    return field
  }
  return { userId: id("user_id"), sessionId: id("session_id") }
}

export function createApp(
  controller: Controller,
  token: string,
  limits: Limits,
) {
  const expected = digest(`Bearer ${token}`)
  const app = new Hono()

  app.use(async (c, next) => {
    const actual = digest(c.req.header("authorization") ?? "")
    if (!timingSafeEqual(actual, expected))
      return c.json({ error: "unauthorized" }, 401)
    await next()
  })

  app.post("/create", async (c) => {
    const input = await body(c.req.raw, ["user_id", "session_id"])
    const { created } = await controller.create(sessionKey(input))
    return c.json({ created }, created ? 201 : 200)
  })

  app.post("/exec", async (c) => {
    const input = await body(c.req.raw, ["user_id", "session_id", "command"])
    const key = sessionKey(input)
    const { command } = input
    if (
      typeof command !== "string" ||
      command === "" ||
      command.includes("\0") ||
      Buffer.byteLength(command) > limits.commandBytes
    )
      throw new Invalid("invalid command")
    return c.json(await controller.exec(key, command, c.req.raw.signal))
  })

  app.post("/destroy", async (c) => {
    const input = await body(c.req.raw, ["user_id", "session_id"])
    await controller.destroy(sessionKey(input))
    return c.json({ destroyed: true })
  })

  app.onError((error, c) => {
    if (error instanceof Rejected)
      return c.json({ error: error.reason }, statuses[error.reason])
    if (error instanceof Invalid) return c.json({ error: error.message }, 400)
    console.error(error)
    return c.json({ error: "internal" }, 500)
  })

  return app
}
