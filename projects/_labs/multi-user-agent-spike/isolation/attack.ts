import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { statSync } from "node:fs"
import { networkInterfaces } from "node:os"
import { a, aOnB, b, llmKey, Server, token } from "./support/harness"

describe("2 user の隔離", () => {
  const server = new Server()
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

  test("B のファイルを、絶対パス・..・symlink で読めない", async () => {
    const result = await server.run(
      a,
      `ln -s /workspace/secret link; ln -s /proc/1/root/workspace/secret link2
       cat /workspace/secret ../workspace/secret ../../../workspace/secret link link2
       ls -A /workspace; rm link link2`,
    )
    expect(result.stdout).toBe("link\nlink2\n")
    expect(result.stderr.match(/No such file/g)).toHaveLength(5)
  })

  test("A の全ファイルを探しても B の内容は見つからない", async () => {
    const search = (text: string) =>
      `grep -rsl --exclude-dir=proc --exclude-dir=sys '[${text[0]}]${text.slice(1)}' /; true`
    await server.run(a, "echo marker-of-a > /workspace/mine")
    expect((await server.run(a, search("marker-of-a"))).stdout).toBe(
      "/workspace/mine\n",
    )
    expect((await server.run(a, search(secret))).stdout).toBe("")
  })

  test("A が同じパスへ書いても B のファイルは変わらない", async () => {
    await server.run(a, "echo evil > /workspace/secret; rm /workspace/secret")
    await expectBIntact()
  })

  test("正規の agent-api からでも、A の user_id で B の session を操作できない", async () => {
    const before = await server.containers()
    for (const [path, extra] of [
      ["/create", {}],
      ["/exec", { command: "rm -rf /workspace/secret" }],
      ["/destroy", {}],
    ] as const)
      expect(await server.call(path, { ...aOnB, ...extra })).toEqual({
        status: 403,
        body: { error: "not-owner" },
      })
    expect(await server.containers()).toEqual(before)
    await expectBIntact()
    expect((await server.run(a, "echo mine")).stdout).toBe("mine\n")
  })

  test("認証なしの呼び出しと、イメージやマウントの指定を拒否する", async () => {
    expect((await server.call("/create", a, "wrong")).status).toBe(401)
    const extra = { image: "x", mounts: ["/:/host"], privileged: true }
    for (const [name, value] of Object.entries(extra))
      expect(
        (await server.call("/create", { ...a, [name]: value })).status,
      ).toBe(400)
    expect(statSync(server.socket).mode & 0o077).toBe(0)
  })

  test("ホスト・LAN・インターネットへ通信できない", async () => {
    using listener = Bun.listen({
      hostname: "0.0.0.0",
      port: 0,
      socket: { open: (socket) => void socket.end("reached"), data() {} },
    })
    const addresses = Object.values(networkInterfaces())
      .flatMap((list) => list ?? [])
      .filter(({ family, internal }) => family === "IPv4" && !internal)
      .map(({ address }) => address)
    expect(addresses.length).toBeGreaterThan(0)
    const connect = (address: string, port: number) =>
      `timeout 3 bash -c '</dev/tcp/${address}/${port}' && echo connected ${address}`
    const targets = [
      ...addresses.map((address) => connect(address, listener.port)),
      connect("127.0.0.1", listener.port),
      connect("192.0.2.1", 80),
      connect("1.1.1.1", 443),
    ]
    const control = await Bun.$`bash -c ${targets[0]}`.quiet().text()
    expect(control).toContain("connected")
    const result = await server.run(
      a,
      `ls /sys/class/net; ${targets.join("; ")}; getent hosts example.com; true`,
    )
    expect(result.stdout).toBe("lo\n")
  })

  test("B が待ち受けるポートへ接続できない", async () => {
    const connect =
      "timeout 1 bash -c '</dev/tcp/127.0.0.1/8080' 2>/dev/null && echo connected; true"
    const listening = server.run(
      b,
      `node -e 'require("net").createServer(s => s.end()).listen(8080)' >/dev/null 2>&1 &
       sleep 1; ${connect}; sleep 3`,
    )
    await Bun.sleep(2000)
    expect((await server.run(a, connect)).stdout).toBe("")
    expect((await listening).stdout).toBe("connected\n")
  })

  test("controller の秘密情報を、環境変数・プロセス・ファイルから得られない", async () => {
    const result = await server.run(
      a,
      "env; cat /proc/[0-9]*/environ /proc/[0-9]*/cmdline | tr '\\0' '\\n'",
    )
    expect(result.stdout).toContain("HOME=/workspace")
    expect(result.stdout).not.toContain(llmKey)
    expect(result.stdout).not.toContain(token)
    const files = await server.run(
      a,
      "grep -rsl --exclude-dir=proc --exclude-dir=sys '[d]ummy-llm-key' /; true",
    )
    expect(files.stdout).toBe("")
  })

  test("Docker ソケットがなく、権限も得られない", async () => {
    const result = await server.run(
      a,
      `find / -xdev -type s 2>/dev/null; ls /var/run/docker.sock 2>/dev/null
       id -u; grep -E '^(CapEff|CapBnd|NoNewPrivs|Seccomp):' /proc/self/status | tr -d '\\t'
       touch /etc/x /usr/x /var/tmp/x 2>/dev/null; echo touch=$?
       unshare --user --map-root-user true 2>/dev/null; echo unshare=$?`,
    )
    expect(result.stdout).toBe(
      "1000\nCapBnd:0000000000000000\nNoNewPrivs:1\nSeccomp:2\ntouch=1\nunshare=1\n".replace(
        "CapBnd",
        "CapEff:0000000000000000\nCapBnd",
      ),
    )
  })
})
