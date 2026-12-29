import type { ExecResult, SandboxDriver } from "./driver"
import type { Limits } from "./limits"
import type { Sandbox, Store } from "./store"

export type Reason =
  "not-owner" | "no-sandbox" | "busy" | "limit" | "user-limit"

export class Rejected extends Error {
  constructor(
    readonly reason: Reason,
    readonly retryAfterMs?: number,
  ) {
    super(reason)
  }
}

export type SessionKey = { userId: string; sessionId: string }

export type CommandResult = ExecResult & { sandbox: "ready" | "discarded" }

export type Created = {
  created: boolean
  /** 以前の agent-sandbox が消えたため、作り直した */
  recreated: boolean
  /** 同じ user の別の agent-sandbox を片付けて、枠を空けた */
  evicted: boolean
}

export type Status = {
  own: { used: number; limit: number }
  all: { used: number; limit: number }
  current: { running: boolean; expiresInMs: number } | null
}

export type ControllerOptions = {
  store: Store
  driver: SandboxDriver
  limits: Limits
  idleMs: number
  lifetimeMs: number
  now?: () => number
}

export class Controller {
  private readonly store: Store
  private readonly driver: SandboxDriver
  private readonly limits: Limits
  private readonly idleMs: number
  private readonly lifetimeMs: number
  private readonly now: () => number
  private readonly running = new Set<string>()

  constructor(options: ControllerOptions) {
    this.store = options.store
    this.driver = options.driver
    this.limits = options.limits
    this.idleMs = options.idleMs
    this.lifetimeMs = options.lifetimeMs
    this.now = options.now ?? Date.now
  }

  async create(key: SessionKey): Promise<Created> {
    let evicted = false
    for (;;) {
      const outcome = this.reserve(key)
      if (outcome.type === "exists")
        return { created: false, recreated: false, evicted }
      if (outcome.type === "evict") {
        await this.discard(outcome.container)
        evicted = true
        continue
      }
      const { container, recreated } = outcome
      try {
        await this.driver.create(container)
      } catch (error) {
        await this.discard(container)
        throw error
      }
      this.touch(container)
      this.store.setState(container, "ready")
      return { created: true, recreated, evicted }
    }
  }

  private reserve(key: SessionKey) {
    const container = `agent-sandbox-${crypto.randomUUID()}`
    return this.store.transaction(() => {
      const owner = this.store.owner(key.sessionId)
      if (owner !== undefined && owner !== key.userId)
        throw new Rejected("not-owner")
      const current = this.store.sandbox(key.sessionId)
      if (current?.state === "ready") return { type: "exists" as const }
      if (current) throw new Rejected("busy")
      const all = this.store.sandboxes()
      const own = all.filter((sandbox) => sandbox.userId === key.userId)
      if (
        all.length >= this.limits.sandboxes ||
        own.length >= this.limits.sandboxesPerUser
      ) {
        const idle = own
          .filter(
            (sandbox) =>
              sandbox.state === "ready" && !this.running.has(sandbox.container),
          )
          .sort((x, y) => x.usedAt - y.usedAt)[0]
        if (idle) return { type: "evict" as const, container: idle.container }
        if (own.length >= this.limits.sandboxesPerUser)
          throw new Rejected("user-limit")
        const next = Math.min(...all.map((sandbox) => sandbox.expiresAt))
        throw new Rejected("limit", Math.max(0, next - this.now()))
      }
      if (owner === undefined) this.store.claim(key.sessionId, key.userId)
      this.store.insert({
        ...key,
        container,
        state: "creating",
        usedAt: this.now(),
        expiresAt: this.now() + this.idleMs,
        diesAt: this.now() + this.lifetimeMs,
      })
      return {
        type: "reserved" as const,
        container,
        recreated: owner !== undefined,
      }
    })
  }

  status(userId: string, sessionId?: string): Status {
    const all = this.store.sandboxes()
    const own = all.filter((sandbox) => sandbox.userId === userId)
    const current = own.find((sandbox) => sandbox.sessionId === sessionId)
    return {
      own: { used: own.length, limit: this.limits.sandboxesPerUser },
      all: { used: all.length, limit: this.limits.sandboxes },
      current: current
        ? {
            running: this.running.has(current.container),
            expiresInMs: Math.max(0, current.expiresAt - this.now()),
          }
        : null,
    }
  }

  async exec(
    key: SessionKey,
    command: string,
    signal?: AbortSignal,
  ): Promise<CommandResult> {
    const { container } = this.ready(key)
    if (this.running.has(container)) throw new Rejected("busy")
    this.running.add(container)
    this.touch(container, this.limits.execMs)
    try {
      let sandbox: CommandResult["sandbox"] = "discarded"
      const result = await this.driver
        .exec(container, command, {
          timeoutMs: this.limits.execMs,
          outputBytes: this.limits.outputBytes,
          signal,
        })
        .finally(async () => {
          sandbox = await this.reapOrDiscard(container)
          if (sandbox === "ready") this.touch(container)
        })
      return { ...result, sandbox }
    } finally {
      this.running.delete(container)
    }
  }

  async destroy(key: SessionKey) {
    const { container } = this.ready(key)
    await this.discard(container)
  }

  /** 期限切れと、実体が消えた agent-sandbox を台帳から片付ける */
  async sweep() {
    const before = this.store.sandboxes()
    const alive = new Set(await this.driver.list())
    const vanished = new Set(
      before
        .filter(
          ({ state, container }) => state === "ready" && !alive.has(container),
        )
        .map(({ container }) => container),
    )
    const now = this.now()
    // 一覧を待つ間に実行が始まり、期限が延びていることがあるため、台帳を読み直して判定する。
    await this.discardAll(
      this.store
        .sandboxes()
        .filter(
          ({ container, expiresAt }) =>
            !this.running.has(container) &&
            (expiresAt <= now || vanished.has(container)),
        )
        .map(({ container }) => container),
    )
  }

  /** 前回の終了時に残ったコンテナと台帳のずれを直す。要求を受け付ける前に呼ぶ */
  async recover() {
    const interrupted = this.store
      .sandboxes()
      .filter((sandbox) => sandbox.state !== "ready")
      .map((sandbox) => sandbox.container)
    const known = new Set(
      this.store.sandboxes().map((sandbox) => sandbox.container),
    )
    const orphans = (await this.driver.list()).filter(
      (container) => !known.has(container),
    )
    await this.discardAll([...interrupted, ...orphans])
    await this.sweep()
    // 前回の終了時に実行中だったコマンドは、controller が落ちても動き続けている。
    await Promise.all(
      this.store
        .sandboxes()
        .map(({ container }) => this.reapOrDiscard(container)),
    )
  }

  private touch(container: string, extraMs = 0) {
    const now = this.now()
    this.store.touch(container, now, now + extraMs + this.idleMs)
  }

  private async reapOrDiscard(container: string) {
    try {
      await this.driver.reap(container)
    } catch {
      await this.discard(container)
      return "discarded" as const
    }
    return "ready" as const
  }

  private ready(key: SessionKey): Sandbox {
    const owner = this.store.owner(key.sessionId)
    if (owner === undefined) throw new Rejected("no-sandbox")
    if (owner !== key.userId) throw new Rejected("not-owner")
    const sandbox = this.store.sandbox(key.sessionId)
    if (!sandbox) throw new Rejected("no-sandbox")
    if (sandbox.state !== "ready") throw new Rejected("busy")
    return sandbox
  }

  private async discard(container: string) {
    // 削除に失敗しても行を残し、枠を空けずに次の sweep で再試行させる。
    this.store.setState(container, "removing")
    this.store.setExpiry(container, 0)
    await this.driver.remove(container)
    this.store.delete(container)
  }

  private async discardAll(containers: string[]) {
    const results = await Promise.allSettled(
      containers.map((container) => this.discard(container)),
    )
    const failed = results.filter((result) => result.status === "rejected")
    if (failed.length > 0)
      throw new AggregateError(
        failed.map((result) => result.reason),
        "failed to discard sandboxes",
      )
  }
}
