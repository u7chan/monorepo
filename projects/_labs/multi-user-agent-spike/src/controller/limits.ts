export const limits = {
  sandboxes: 2,
  sandboxesPerUser: 1,
  workspaceMiB: 256,
  tmpMiB: 32,
  memoryMiB: 512,
  cpus: 1,
  pids: 128,
  execMs: 60_000,
  outputBytes: 64 * 1024,
  commandBytes: 32 * 1024,
}

export type Limits = typeof limits
