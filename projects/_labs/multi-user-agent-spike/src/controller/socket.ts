import { Database } from "bun:sqlite"
import { lstatSync, rmSync } from "node:fs"

/**
 * 返り値を保持している間、同じソケットを使う controller は他に起動できない。
 * PID ファイルや接続の確認では、異常終了の後始末や同時起動の隙間が残る。
 */
export function lockSocket(path: string) {
  const lock = new Database(`${path}.lock`)
  try {
    lock.exec("BEGIN EXCLUSIVE")
  } catch (cause) {
    lock.close()
    throw new Error(`controller is already running on ${path}`, { cause })
  }
  return lock
}

export function removeStaleSocket(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isSocket())
    throw new Error(`CONTROLLER_SOCKET is not a socket: ${path}`)
  rmSync(path)
}
