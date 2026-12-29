import type { ExecOptions, ExecResult, SandboxDriver, Stopped } from "./driver"
import type { Limits } from "./limits"

export type DockerOptions = {
  image: string
  instance: string
  lifetimeSeconds: number
  limits: Limits
}

const instanceLabel = "agent-sandbox.instance"
const adminTimeoutMs = 20_000

function dockerEnv() {
  const env: Record<string, string> = {}
  for (const name of ["PATH", "HOME", "DOCKER_HOST"]) {
    const value = process.env[name]
    if (value) env[name] = value
  }
  return env
}

function spawn(args: string[]) {
  return Bun.spawn(["docker", ...args], {
    env: dockerEnv(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
}

export function createArgs(container: string, options: DockerOptions) {
  const { image, instance, lifetimeSeconds, limits } = options
  const tmpfs = "rw,nosuid,nodev"
  return [
    "run",
    "--detach",
    "--rm",
    "--pull=never",
    `--name=${container}`,
    `--label=${instanceLabel}=${instance}`,
    "--user=1000:1000",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--network=none",
    "--ipc=none",
    // 既定のログドライバーだと、/proc/1/fd/1 への書き込みでホストのディスクを埋められる。
    "--log-driver=none",
    `--memory=${limits.memoryMiB}m`,
    `--memory-swap=${limits.memoryMiB}m`,
    `--cpus=${limits.cpus}`,
    `--pids-limit=${limits.pids}`,
    "--ulimit=core=0",
    "--env=HOME=/workspace",
    `--tmpfs=/workspace:${tmpfs},size=${limits.workspaceMiB}m,uid=1000,gid=1000,mode=0700`,
    `--tmpfs=/tmp:${tmpfs},size=${limits.tmpMiB}m,mode=1777`,
    "--workdir=/workspace",
    "--entrypoint=bash",
    image,
    "-c",
    // sleep だけを PID 1 にすると、孤児プロセスが回収されずに PID の上限を使い切る。
    // sleep を子にするのは、reap がそれを止めても PID 1 を残すため。
    `while ((SECONDS < ${lifetimeSeconds})); do sleep $((${lifetimeSeconds} - SECONDS)) & wait; done`,
  ]
}

export function commandArgs(command: string) {
  // 既定の優先度だと、メモリ不足のときに PID 1 が先に止められ、作業領域ごと消えることがある。
  const wrapper = 'echo 1000 > /proc/self/oom_score_adj; exec bash -c "$1"'
  return ["bash", "-c", wrapper, "bash", command]
}

export class DockerDriver implements SandboxDriver {
  constructor(private readonly options: DockerOptions) {}

  /** --pull=never で起動するため、イメージがなければ、依頼が来る前に気づけるようにする */
  async checkImage() {
    await this.admin([
      "image",
      "inspect",
      "--format={{.Id}}",
      this.options.image,
    ])
  }

  async create(container: string) {
    await this.admin(createArgs(container, this.options))
  }

  async exec(
    container: string,
    command: string,
    { timeoutMs, outputBytes, signal }: ExecOptions,
  ): Promise<ExecResult> {
    const child = spawn(["exec", container, ...commandArgs(command)])
    let stopped: Stopped = null
    const stop = (reason: Stopped) => {
      if (stopped) return
      stopped = reason
      child.kill("SIGKILL")
    }
    const abort = () => stop("aborted")
    const timer = setTimeout(() => stop("timeout"), timeoutMs)
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) abort()

    let remaining = outputBytes
    const collect = async (stream: ReadableStream<Uint8Array>) => {
      const chunks: Uint8Array[] = []
      for await (const chunk of stream) {
        const kept = chunk.subarray(0, remaining)
        remaining -= kept.length
        chunks.push(kept)
        if (kept.length < chunk.length) {
          stop("output")
          break
        }
      }
      return Buffer.concat(chunks).toString("utf8")
    }

    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        collect(child.stdout),
        collect(child.stderr),
        child.exited,
      ])
      return { exitCode: stopped ? null : exitCode, stdout, stderr, stopped }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
    }
  }

  async reap(container: string) {
    await this.admin([
      "exec",
      container,
      "bash",
      "-c",
      "kill -9 -1 2>/dev/null; exit 0",
    ])
  }

  async remove(container: string) {
    try {
      await this.admin(["rm", "--force", container])
    } catch (error) {
      if (!/No such container|already in progress/i.test(String(error)))
        throw error
    }
  }

  async list() {
    const output = await this.admin([
      "ps",
      "--all",
      `--filter=label=${instanceLabel}=${this.options.instance}`,
      "--format={{.Names}}",
    ])
    return output.split("\n").filter(Boolean)
  }

  private async admin(args: string[]) {
    const child = spawn(args)
    const timer = setTimeout(() => child.kill("SIGKILL"), adminTimeoutMs)
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        child.stdout.text(),
        child.stderr.text(),
        child.exited,
      ])
      if (exitCode !== 0)
        throw new Error(`docker ${args[0]} failed: ${stderr.trim()}`)
      return stdout
    } finally {
      clearTimeout(timer)
    }
  }
}
