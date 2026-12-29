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
import { removeStaleSocket } from "../src/controller/socket"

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

test("前回の異常終了で残ったソケットは消す", () => {
  const child = Bun.spawnSync([
    process.execPath,
    "-e",
    `Bun.serve({ unix: ${JSON.stringify(path)}, fetch: () => new Response() }); process.kill(process.pid, "SIGKILL")`,
  ])
  expect(child.signalCode).toBe("SIGKILL")
  expect(lstatSync(path).isSocket()).toBe(true)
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
