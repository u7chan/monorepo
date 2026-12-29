import { describe, expect, test } from "bun:test"
import { a, aOnB, b, Server } from "./support/harness"

describe("回収", () => {
  test("agent-api から要求が来なくなれば、期限後に消える", async () => {
    const server = new Server({
      SANDBOX_IDLE_MS: "1500",
      SWEEP_INTERVAL_MS: "200",
    })
    try {
      await server.start()
      await server.call("/create", a)
      expect(await server.containers()).toHaveLength(1)
      await server.waitUntilEmpty(10_000)
    } finally {
      await server.stop()
    }
  })

  test("controller が止まったままでも、寿命で消える", async () => {
    const server = new Server({ SANDBOX_LIFETIME_SECONDS: "3" })
    try {
      await server.start()
      await server.call("/create", a)
      await server.crash()
      expect(await server.containers()).toHaveLength(1)
      await server.waitUntilEmpty(20_000)
    } finally {
      await server.stop()
    }
  })

  test("controller が落ちても、再起動後に前のコマンドを止め、同じ user だけが使い続けられる", async () => {
    const server = new Server()
    try {
      await server.start()
      await server.call("/create", b)
      await server.run(b, "echo kept > file")
      const abandoned = server
        .run(b, "while sleep 0.2; do echo late >> file; done")
        .catch(() => null)
      await Bun.sleep(1000)
      await server.crash()
      await server.start()
      await abandoned
      const before = await server.run(b, "cat file")
      expect(before.stdout).toStartWith("kept\nlate\n")
      await Bun.sleep(1000)
      expect((await server.run(b, "cat file")).stdout).toBe(before.stdout)
      expect(
        (await server.call("/exec", { ...aOnB, command: "cat file" })).status,
      ).toBe(403)
    } finally {
      await server.stop()
    }
  })

  test("二重に起動しても、先の controller と実行中のコマンドに影響しない", async () => {
    const server = new Server()
    try {
      await server.start()
      await server.call("/create", a)
      const running = server.run(a, "sleep 3; echo done")
      await Bun.sleep(500)
      const duplicate = await server.startDuplicate()
      expect(duplicate.exitCode).toBe(1)
      expect(duplicate.stderr).toContain("already running")
      const { exitCode, stdout } = await running
      expect({ exitCode, stdout }).toEqual({ exitCode: 0, stdout: "done\n" })
      expect((await server.run(a, "echo ok")).stdout).toBe("ok\n")
    } finally {
      await server.stop()
    }
  })
})
