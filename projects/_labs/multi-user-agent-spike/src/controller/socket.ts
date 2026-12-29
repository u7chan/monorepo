import { lstatSync, rmSync } from "node:fs"

export function removeStaleSocket(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isSocket())
    throw new Error(`CONTROLLER_SOCKET is not a socket: ${path}`)
  rmSync(path)
}
