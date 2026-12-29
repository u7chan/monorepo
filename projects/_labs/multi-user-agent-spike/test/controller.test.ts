import { beforeEach, describe, expect, test } from "bun:test"
import { createApp } from "../src/controller/app"
import { Controller } from "../src/controller/controller"
import { createArgs } from "../src/controller/docker"
import type { ExecResult, SandboxDriver } from "../src/controller/driver"
import { limits } from "../src/controller/limits"
import { Store } from "../src/controller/store"

const token = "test-token-".padEnd(40, "x")
const idleMs = 1000

class FakeDriver implements SandboxDriver {
  containers = new Set<string>()
  commands: string[] = []
  failCreate = false
  failReap = false
  failRemove = false
  hold: Promise<void> | null = null

  async create(container: string) {
    this.containers.add(container)
    if (this.failCreate) throw new Error("create failed")
  }
  async exec(_: string, command: string): Promise<ExecResult> {
    this.commands.push(command)
    await this.hold
    return { exitCode: 0, stdout: "ok", stderr: "", stopped: null }
  }
  async reap() {
    if (this.failReap) throw new Error("reap failed")
  }
  async remove(container: string) {
    if (this.failRemove) throw new Error("remove failed")
    this.containers.delete(container)
  }
  async list() {
    return [...this.containers]
  }
}

let driver: FakeDriver
let store: Store
let now: number
let controller: Controller
let app: ReturnType<typeof createApp>

beforeEach(() => {
  driver = new FakeDriver()
  store = new Store(":memory:")
  now = 0
  controller = new Controller({
    store,
    driver,
    limits,
    idleMs,
    now: () => now,
  })
  app = createApp(controller, token, limits)
})

async function call(
  path: string,
  body: unknown,
  authorization = `Bearer ${token}`,
) {
  const response = await app.request(path, {
    method: "POST",
    headers: { authorization },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

const a = { user_id: "user-a", session_id: "session-a" }
const b = { user_id: "user-b", session_id: "session-b" }
const aOnB = { user_id: "user-a", session_id: "session-b" }

describe("呼び出し元の認証", () => {
  test.each(["", "Bearer wrong", token])("%p は拒否する", async (header) => {
    expect((await call("/create", a, header)).status).toBe(401)
    expect(driver.containers.size).toBe(0)
  })
})

describe("所有者の照合", () => {
  test("他人の session は実行も破棄も再作成もできない", async () => {
    await call("/create", b)
    for (const [path, extra] of [
      ["/create", {}],
      ["/exec", { command: "id" }],
      ["/destroy", {}],
    ] as const) {
      expect(await call(path, { ...aOnB, ...extra })).toEqual({
        status: 403,
        body: { error: "not-owner" },
      })
    }
    expect(driver.commands).toEqual([])
    expect(driver.containers.size).toBe(1)
  })

  test("破棄した後も session の所有者は変わらない", async () => {
    await call("/create", b)
    await call("/destroy", b)
    expect((await call("/create", aOnB)).status).toBe(403)
    expect((await call("/create", b)).status).toBe(201)
  })
})

describe("入力", () => {
  test.each(["image", "mounts", "privileged", "container"])(
    "%s は指定できない",
    async (field) => {
      expect((await call("/create", { ...a, [field]: "x" })).status).toBe(400)
      expect(driver.containers.size).toBe(0)
    },
  )

  test.each(["", "--privileged", "a/b", "x".repeat(65), 1, null])(
    "user_id が %p なら拒否する",
    async (user_id) => {
      expect((await call("/create", { ...a, user_id })).status).toBe(400)
    },
  )

  test("空・NUL 入り・長すぎるコマンドは拒否する", async () => {
    await call("/create", a)
    for (const command of ["", "a\0b", "x".repeat(limits.commandBytes + 1)])
      expect((await call("/exec", { ...a, command })).status).toBe(400)
    expect(driver.commands).toEqual([])
  })
})

describe("同時実行数", () => {
  test("1 user あたりの上限を超えない", async () => {
    const own = (n: number) =>
      call("/create", { ...a, session_id: `session-${n}` })
    for (let n = 0; n < limits.sandboxesPerUser; n++)
      expect((await own(n)).status).toBe(201)
    expect((await own(limits.sandboxesPerUser)).status).toBe(429)
    expect((await call("/create", b)).status).toBe(201)
  })

  test("並行して要求しても、全体の上限を超えない", async () => {
    const results = await Promise.all(
      Array.from({ length: limits.sandboxes + 2 }, (_, id) =>
        call("/create", { user_id: `u-${id}`, session_id: `s-${id}` }),
      ),
    )
    expect(results.filter(({ status }) => status === 201)).toHaveLength(
      limits.sandboxes,
    )
    expect(driver.containers.size).toBe(limits.sandboxes)
  })

  test("作成に失敗したら枠を返す", async () => {
    driver.failCreate = true
    expect((await call("/create", a)).status).toBe(500)
    driver.failCreate = false
    expect((await call("/create", a)).status).toBe(201)
    expect(driver.containers.size).toBe(1)
  })

  test("同じ session の実行は同時に 1 つまで", async () => {
    await call("/create", a)
    const gate = Promise.withResolvers<void>()
    driver.hold = gate.promise
    const first = call("/exec", { ...a, command: "one" })
    await Bun.sleep(1)
    expect((await call("/exec", { ...a, command: "two" })).status).toBe(409)
    gate.resolve()
    expect((await first).status).toBe(200)
  })
})

describe("回収", () => {
  test("使われないまま期限を過ぎたものだけを消す", async () => {
    await call("/create", a)
    now = idleMs - 1
    await call("/create", b)
    now = idleMs
    await controller.sweep()
    expect(store.sandbox("session-a")).toBeNull()
    expect(store.sandbox("session-b")).not.toBeNull()
  })

  test("実行すると期限が延びる", async () => {
    await call("/create", a)
    now = idleMs - 1
    await call("/exec", { ...a, command: "id" })
    now = idleMs
    await controller.sweep()
    expect(driver.containers.size).toBe(1)
  })

  test("プロセスを止められなければ、agent-sandbox ごと捨てる", async () => {
    await call("/create", a)
    driver.failReap = true
    expect(await call("/exec", { ...a, command: "id" })).toMatchObject({
      body: { sandbox: "discarded" },
    })
    expect(driver.containers.size).toBe(0)
  })

  test("削除に失敗したら枠を空けず、次の sweep で消す", async () => {
    await call("/create", a)
    driver.failRemove = true
    expect((await call("/destroy", a)).status).toBe(500)
    expect((await call("/create", a)).status).toBe(409)
    driver.failRemove = false
    await controller.sweep()
    expect(driver.containers.size).toBe(0)
    expect((await call("/create", a)).status).toBe(201)
  })

  test("実体が消えたら枠を空ける", async () => {
    await call("/create", a)
    driver.containers.clear()
    await controller.sweep()
    expect((await call("/create", a)).status).toBe(201)
  })

  test("再起動時に、台帳にないものと作りかけを消し、使用中は残す", async () => {
    await call("/create", a)
    const kept = [...driver.containers]
    driver.containers.add("orphan")
    driver.containers.add("half")
    store.claim("session-b", "user-b")
    store.insert({
      userId: "user-b",
      sessionId: "session-b",
      container: "half",
      state: "creating",
      expiresAt: idleMs,
    })
    await controller.recover()
    expect([...driver.containers]).toEqual(kept)
  })
})

test("コンテナの起動引数に、隔離の指定がすべて入る", () => {
  const args = createArgs("name", {
    image: "image",
    instance: "test",
    lifetimeSeconds: 60,
    limits,
  })
  for (const flag of [
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--user=1000:1000",
    "--ipc=none",
    "--log-driver=none",
    "--memory=512m",
    "--memory-swap=512m",
    "--cpus=1",
    "--pids-limit=128",
  ])
    expect(args).toContain(flag)
  expect(args.join(" ")).not.toMatch(/--(volume|mount|env|privileged|device)/)
})
