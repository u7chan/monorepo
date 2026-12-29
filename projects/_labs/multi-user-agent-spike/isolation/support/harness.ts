import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { CommandResult } from "../../src/controller/controller"

export const token = crypto.randomUUID() + crypto.randomUUID()
export const llmKey = `dummy-llm-key-${crypto.randomUUID()}`

export const a = { user_id: "user-a", session_id: "session-a" }
export const b = { user_id: "user-b", session_id: "session-b" }
export const aOnB = { user_id: "user-a", session_id: "session-b" }

export async function docker(...args: string[]) {
  return (await Bun.$`docker ${args}`.quiet().text()).trim()
}

export class Server {
  readonly dataDir = mkdtempSync(join(tmpdir(), "agent-sandbox-controller-"))
  readonly instance = `isolation-${crypto.randomUUID()}`
  readonly socket = join(this.dataDir, "controller.sock")
  private child: Bun.Subprocess | null = null

  constructor(private readonly env: Record<string, string> = {}) {}

  private spawn() {
    return Bun.spawn(["bun", "--no-env-file", "src/controller/server.ts"], {
      cwd: join(import.meta.dir, "../.."),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DOCKER_HOST: process.env.DOCKER_HOST,
        CONTROLLER_TOKEN: token,
        LLM_API_KEY: llmKey,
        DATA_DIR: this.dataDir,
        CONTROLLER_INSTANCE: this.instance,
        ...this.env,
      },
      stdout: "pipe",
      stderr: "pipe",
    })
  }

  async start() {
    const child = this.spawn()
    this.child = child
    for await (const chunk of child.stdout)
      if (new TextDecoder().decode(chunk).includes("ready")) return
    throw new Error(
      `controller did not start: ${await new Response(child.stderr).text()}`,
    )
  }

  /** 同じ設定で 2 つ目を起動し、すぐに終了することを期待する */
  async startDuplicate() {
    const child = this.spawn()
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000)
    const [exitCode, stderr] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ])
    clearTimeout(timer)
    return { exitCode, stderr }
  }

  async crash() {
    this.child?.kill("SIGKILL")
    await this.child?.exited
  }

  async call(path: string, body: unknown, bearer = token) {
    const response = await fetch(`http://controller${path}`, {
      unix: this.socket,
      method: "POST",
      headers: { authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }

  async run(key: typeof a, command: string): Promise<CommandResult> {
    const { status, body } = await this.call("/exec", { ...key, command })
    if (status !== 200) throw new Error(`${status} ${JSON.stringify(body)}`)
    return body as CommandResult
  }

  async containers() {
    const names = await docker(
      "ps",
      "--all",
      `--filter=label=agent-sandbox.instance=${this.instance}`,
      "--format={{.Names}}",
    )
    return names.split("\n").filter(Boolean)
  }

  async waitUntilEmpty(ms: number) {
    const deadline = Date.now() + ms
    while ((await this.containers()).length > 0) {
      if (Date.now() > deadline) throw new Error("containers remain")
      await Bun.sleep(100)
    }
  }

  async stop() {
    await this.crash()
    // 作成の途中で止めると、この時点の一覧に出ないコンテナが後から現れる。
    for (const delay of [0, 1000]) {
      await Bun.sleep(delay)
      for (const name of await this.containers())
        await docker("rm", "--force", name)
    }
    rmSync(this.dataDir, { recursive: true, force: true })
  }
}
