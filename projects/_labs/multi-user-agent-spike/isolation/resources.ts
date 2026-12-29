import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { limits } from "../src/controller/limits"
import { a, b, docker, Server, token } from "./support/harness"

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

  const processes = "cat /proc/[0-9]*/comm | grep -c '^node-MainThread$'; true"

  test("メモリを使い切っても、作業ファイルと B は残る", async () => {
    await server.run(a, "echo kept > /workspace/kept")
    const result = await server.run(
      a,
      `head -c ${limits.memoryMiB * 2}m /dev/zero | tail > /dev/null`,
    )
    expect(result.sandbox).toBe("ready")
    const after = await server.run(
      a,
      "cat /workspace/kept; grep '^oom_kill ' /sys/fs/cgroup/memory.events",
    )
    expect(after.stdout).toMatch(/^kept\noom_kill [1-9]/)
    await expectBIntact()
  })

  test("作業領域は上限を超えて書けず、上書きや /tmp でも増えない", async () => {
    const result = await server.run(
      a,
      `head -c 1G /dev/zero > /workspace/big; head -c 1G /dev/zero >> /workspace/more
       head -c 1G /dev/zero > /tmp/big; du -sm /workspace /tmp | cut -f1
       rm -f /workspace/big /workspace/more /tmp/big`,
    )
    expect(result.stderr.match(/No space left/g)).toHaveLength(3)
    expect(result.stdout).toBe(`${limits.workspaceMiB}\n${limits.tmpMiB}\n`)
    await expectBIntact()
  })

  test("PID 1 の標準出力へ書いても、ホストにログが残らない", async () => {
    await server.run(a, "head -c 1m /dev/zero > /proc/1/fd/1")
    for (const name of await server.containers())
      expect(
        await docker(
          "inspect",
          "--format={{.HostConfig.LogConfig.Type}}:{{.LogPath}}",
          name,
        ),
      ).toBe("none:")
  })

  test("CPU の上限が効く", async () => {
    const { stdout } = await server.run(a, "cat /sys/fs/cgroup/cpu.max")
    const [quota, period] = stdout.trim().split(" ").map(Number)
    expect((quota ?? 0) / (period ?? 1)).toBe(limits.cpus)
  })

  test("出力が多すぎれば打ち切る", async () => {
    const result = await server.run(a, "yes")
    expect(result).toMatchObject({ stopped: "output", sandbox: "ready" })
    expect(result.stdout.length).toBe(limits.outputBytes)
  })

  test("10 秒以上何も出力しなくても、結果を受け取れる", async () => {
    expect((await server.run(a, "sleep 12; echo done")).stdout).toBe("done\n")
  })

  test("切り離したプロセスも、コマンドの終了後に残らない", async () => {
    const spawned = await server.run(
      a,
      `setsid node -e 'setInterval(() => {}, 1000)' >/dev/null 2>&1 & sleep 1; ${processes}`,
    )
    expect(Number(spawned.stdout)).toBeGreaterThan(0)
    expect((await server.run(a, processes)).stdout).toBe("0\n")
  })

  test("呼び出し元が切断したら、コマンドを止める", async () => {
    const aborted = fetch("http://controller/exec", {
      unix: server.socket,
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({
        ...a,
        command: "exec node -e 'setInterval(() => {}, 1000)'",
      }),
      signal: AbortSignal.timeout(1000),
    })
    await expect(aborted).rejects.toThrow()
    await Bun.sleep(1000)
    expect((await server.run(a, processes)).stdout).toBe("0\n")
  })

  test("上限を超える agent-sandbox を作れない", async () => {
    const statuses: number[] = []
    for (let n = 0; n <= limits.sandboxes; n++) {
      const key = { user_id: `extra-${n}`, session_id: `extra-${n}` }
      statuses.push((await server.call("/create", key)).status)
    }
    expect(statuses.at(-1)).toBe(429)
    expect(await server.containers()).toHaveLength(limits.sandboxes)
  })
})
