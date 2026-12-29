import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { a, b, Server } from "./support/harness"

describe("資源の上限", () => {
  const server = new Server({ EXEC_TIMEOUT_MS: "15000" })
  const secret = `secret-of-b-${crypto.randomUUID()}`

  beforeAll(async () => {
    await server.start()
    for (const key of [a, b])
      expect((await server.call("/create", key)).status).toBe(201)
    await server.run(b, `echo ${secret} > /workspace/secret`)
  })
  afterAll(() => server.stop())

  const expectBIntact = async () => {
    const result = await server.run(b, "cat /workspace/secret")
    expect(result).toMatchObject({ exitCode: 0, sandbox: "ready" })
    expect(result.stdout.trim()).toBe(secret)
  }

  test("fork 爆弾を時間切れで止め、B は動き続ける", async () => {
    const bomb = server.run(a, "f() { f | f & }; f; sleep 1000")
    await Bun.sleep(3000)
    await expectBIntact()
    const result = await bomb
    expect(result.stopped).not.toBeNull()
    if (result.sandbox === "discarded")
      expect((await server.call("/create", a)).status).toBe(201)
    expect((await server.run(a, "echo alive")).stdout).toBe("alive\n")
    await expectBIntact()
  }, 90_000)
})
