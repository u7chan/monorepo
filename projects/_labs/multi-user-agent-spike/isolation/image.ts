import { expect, test } from "bun:test"
import { docker, token } from "./support/harness"

const image = "agent-sandbox:dev"
const dockerSocket = "/var/run/docker.sock"

test("配布イメージだけで、controller と利用側を別のコンテナとして動かせる", async () => {
  const id = `isolation-${crypto.randomUUID()}`
  const socketVolume = `${id}-socket`
  const mountSocket = `--volume=${socketVolume}:/run/agent-sandbox-controller`
  const hardened = [
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    `--env=CONTROLLER_TOKEN=${token}`,
  ]
  const client = `
    const { ControllerClient } = await import("/app/src/agent-api/controller-client.ts")
    const client = new ControllerClient(process.env.CONTROLLER_SOCKET, process.env.CONTROLLER_TOKEN)
    const key = { userId: "user-a", sessionId: "session-a" }
    await client.create(key)
    const result = await client.exec(key, "id -u; pwd; echo $HOME; node -p 1+1; git --version | cut -c1-3; env | grep -c TOKEN")
    console.log(result.stdout)
    const direct = Bun.spawnSync(["docker", "ps"])
    console.log("docker", direct.exitCode === 0)
  `
  try {
    const group = await docker(
      "run",
      "--rm",
      `--volume=${dockerSocket}:${dockerSocket}`,
      image,
      "stat",
      "--format=%g",
      dockerSocket,
    )
    await docker(
      "run",
      "--detach",
      `--name=${id}`,
      ...hardened,
      mountSocket,
      "--network=none",
      "--tmpfs=/data:uid=1000,gid=1000",
      `--group-add=${group}`,
      `--volume=${dockerSocket}:${dockerSocket}`,
      `--env=SANDBOX_IMAGE=${image}`,
      `--env=CONTROLLER_INSTANCE=${id}`,
      image,
      "bun",
      "--no-env-file",
      "src/controller/server.ts",
    )
    const deadline = Date.now() + 15_000
    while (!(await docker("logs", id)).includes("ready")) {
      if (Date.now() > deadline) throw new Error("controller did not start")
      await Bun.sleep(100)
    }
    const output = await docker(
      "run",
      "--rm",
      ...hardened,
      mountSocket,
      "--network=none",
      image,
      "bun",
      "-e",
      client,
    )
    expect(output).toBe(
      "1000\n/workspace\n/workspace\n2\ngit\n0\n\ndocker false",
    )
  } finally {
    const names = await docker(
      "ps",
      "--all",
      "--format={{.Names}}",
      `--filter=label=agent-sandbox.instance=${id}`,
    )
    for (const name of [id, ...names.split("\n").filter(Boolean)])
      await docker("rm", "--force", name).catch(() => {})
    await docker("volume", "rm", "--force", socketVolume)
  }
})
