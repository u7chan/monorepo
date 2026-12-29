import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { lockSocket, removeStaleSocket } from "../src/controller/socket"

let dir: string
let path: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "controller-socket-"))
  path = join(dir, "controller.sock")
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test("何もなければ、そのまま進む", () => {
  expect(() => removeStaleSocket(path)).not.toThrow()
})

function leaveStaleSocket(at: string) {
  const child = Bun.spawnSync([
    process.execPath,
    "-e",
    `Bun.serve({ unix: ${JSON.stringify(at)}, fetch: () => new Response() }); process.kill(process.pid, "SIGKILL")`,
  ])
  expect(child.signalCode).toBe("SIGKILL")
  expect(lstatSync(at).isSocket()).toBe(true)
}

test("前回の異常終了で残ったソケットは消す", () => {
  leaveStaleSocket(path)
  removeStaleSocket(path)
  expect(existsSync(path)).toBe(false)
})

test("通常のファイルは消さずに中止する", () => {
  writeFileSync(path, "ledger")
  expect(() => removeStaleSocket(path)).toThrow("not a socket")
  expect(readFileSync(path, "utf8")).toBe("ledger")
})

test("シンボリックリンクは、リンクも指す先も消さずに中止する", () => {
  const target = join(dir, "target")
  writeFileSync(target, "ledger")
  symlinkSync(target, path)
  expect(() => removeStaleSocket(path)).toThrow("not a socket")
  expect(lstatSync(path).isSymbolicLink()).toBe(true)
  expect(readFileSync(target, "utf8")).toBe("ledger")
})

test("残ったソケットへのシンボリックリンクも、消さずに中止する", () => {
  const target = join(dir, "target.sock")
  leaveStaleSocket(target)
  symlinkSync(target, path)
  expect(() => removeStaleSocket(path)).toThrow("not a socket")
  expect(lstatSync(path).isSymbolicLink()).toBe(true)
  expect(lstatSync(target).isSocket()).toBe(true)
})

test("ロックは 1 つのプロセスだけが持てて、異常終了すれば次が取れる", async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { lockSocket } = await import(${JSON.stringify(join(import.meta.dir, "../src/controller/socket.ts"))}); globalThis.lock = lockSocket(${JSON.stringify(path)}); console.log("locked"); setInterval(() => {}, 1000)`,
    ],
    { stdout: "pipe" },
  )
  try {
    const { value } = await child.stdout.getReader().read()
    expect(new TextDecoder().decode(value)).toBe("locked\n")
    expect(() => lockSocket(path)).toThrow("already running")
  } finally {
    child.kill("SIGKILL")
    await child.exited
  }
  lockSocket(path).close()
})
