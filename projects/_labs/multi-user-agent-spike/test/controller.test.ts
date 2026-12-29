import { beforeEach, describe, expect, test } from "bun:test"
import { createApp } from "../src/controller/app"
import { Controller } from "../src/controller/controller"
import { createArgs } from "../src/controller/docker"
import type { ExecResult, SandboxDriver } from "../src/controller/driver"
import { limits } from "../src/controller/limits"
import { Store } from "../src/controller/store"

const token = "test-token-".padEnd(40, "x")
const idleMs = 1000
const lifetimeMs = 5000

class FakeDriver implements SandboxDriver {
  containers = new Set<string>()
  commands: string[] = []
  failCreate = false
  failReap = false
  failRemove = false
  hold: Promise<void> | null = null
  holdList: Promise<void> | null = null
  failExec = false
  reaped: string[] = []

  async create(container: string) {
    this.containers.add(container)
    if (this.failCreate) throw new Error("create failed")
  }
  async exec(_: string, command: string): Promise<ExecResult> {
    this.commands.push(command)
    await this.hold
    if (this.failExec) throw new Error("exec failed")
    return { exitCode: 0, stdout: "ok", stderr: "", stopped: null }
  }
  async reap(container: string) {
    this.reaped.push(container)
    if (this.failReap) throw new Error("reap failed")
  }
  async remove(container: string) {
    if (this.failRemove) throw new Error("remove failed")
    this.containers.delete(container)
  }
  async list() {
    const containers = [...this.containers]
    await this.holdList
    return containers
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
    lifetimeMs,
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
  test("1 user の上限に達したら、最も長く使っていない自分のものと入れ替える", async () => {
    const own = (n: number) =>
      call("/create", { ...a, session_id: `session-${n}` })
    for (let n = 0; n < limits.sandboxesPerUser; n++)
      expect((await own(n)).status).toBe(201)
    await call("/create", b)
    now = 1
    await call("/exec", { ...a, session_id: "session-0", command: "id" })
    expect(await own(limits.sandboxesPerUser)).toEqual({
      status: 201,
      body: { created: true, recreated: false, evicted: true },
    })
    expect(driver.containers.size).toBe(limits.sandboxesPerUser + 1)
    expect(store.sandbox("session-0")).not.toBeNull()
    expect(store.sandbox("session-1")).toBeNull()
    expect(store.sandbox(b.session_id)).not.toBeNull()
    expect(await own(1)).toMatchObject({ body: { recreated: true } })
  })

  test("寿命が近くても、再起動を挟んでも、最近使ったものは残す", async () => {
    const [first, second, third] = [1, 2, 3].map((n) => ({
      ...a,
      session_id: `session-${n}`,
    }))
    await call("/create", first)
    for (now = 0; now < lifetimeMs - idleMs; now += idleMs / 2)
      await call("/exec", { ...first, command: "id" })
    await call("/create", second)
    now += idleMs / 2
    await call("/exec", { ...first, command: "id" })
    now += 1
    await controller.recover()
    await call("/create", third)
    expect(store.sandbox("session-1")).not.toBeNull()
    expect(store.sandbox("session-2")).toBeNull()
  })

  test("実行中のものは片付けない", async () => {
    const gate = Promise.withResolvers<void>()
    driver.hold = gate.promise
    const running: Promise<unknown>[] = []
    for (let n = 0; n < limits.sandboxesPerUser; n++) {
      const key = { ...a, session_id: `session-${n}` }
      await call("/create", key)
      running.push(call("/exec", { ...key, command: "wait" }))
    }
    await Bun.sleep(1)
    expect(await call("/create", { ...a, session_id: "new" })).toMatchObject({
      status: 429,
      body: { error: "user-limit" },
    })
    gate.resolve()
    await Promise.all(running)
  })

  test("全体が埋まったら、他人のものは片付けず、空く時期を返す", async () => {
    for (let n = 0; n < limits.sandboxes; n++)
      await call("/create", { user_id: `u-${n}`, session_id: `s-${n}` })
    now = 400
    expect(await call("/create", a)).toMatchObject({
      status: 429,
      body: { error: "limit", retryAfterMs: idleMs - 400 },
    })
    expect(driver.containers.size).toBe(limits.sandboxes)
  })

  test("状態には、自分の session だけが出る", async () => {
    await call("/create", b)
    expect((await call("/status", aOnB)).body).toEqual({
      own: { used: 0, limit: limits.sandboxesPerUser },
      all: { used: 1, limit: limits.sandboxes },
      current: null,
    })
    expect((await call("/status", b)).body).toMatchObject({
      current: { running: false, expiresInMs: idleMs },
    })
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

  test("片付けの判定中に実行が始まったら、消さない", async () => {
    await call("/create", a)
    const gate = Promise.withResolvers<void>()
    driver.holdList = gate.promise
    now = idleMs - 1
    const sweeping = controller.sweep()
    await call("/exec", { ...a, command: "id" })
    now = idleMs
    gate.resolve()
    await sweeping
    expect(driver.containers.size).toBe(1)
    expect((await call("/exec", { ...a, command: "id" })).status).toBe(200)
  })

  test("使い続けても、寿命を過ぎた期限にはならない", async () => {
    await call("/create", a)
    for (now = 0; now < lifetimeMs; now += idleMs / 2)
      await call("/exec", { ...a, command: "id" })
    expect(store.sandbox("session-a")?.expiresAt).toBe(lifetimeMs)
    now = lifetimeMs
    await controller.sweep()
    expect(store.sandbox("session-a")).toBeNull()
  })

  test("実行の呼び出し自体が失敗しても、プロセスを止める", async () => {
    await call("/create", a)
    driver.failExec = true
    expect((await call("/exec", { ...a, command: "id" })).status).toBe(500)
    expect(driver.reaped).toEqual([...driver.containers])
  })

  test("再起動時に、前回のプロセスを止めてから使う。止められなければ捨てる", async () => {
    await call("/create", a)
    await controller.recover()
    expect(driver.reaped).toEqual([...driver.containers])
    expect(store.sandbox("session-a")?.state).toBe("ready")
    driver.failReap = true
    await controller.recover()
    expect(driver.containers.size).toBe(0)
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
      usedAt: 0,
      expiresAt: idleMs,
      diesAt: lifetimeMs,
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
  expect(args.filter((arg) => arg.startsWith("--env"))).toEqual([
    "--env=HOME=/workspace",
  ])
  expect(args.join(" ")).not.toMatch(/--(volume|mount|privileged|device)/)
})
