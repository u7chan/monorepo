export type Stopped = "timeout" | "output" | "aborted" | null

export type ExecResult = {
  exitCode: number | null
  stdout: string
  stderr: string
  stopped: Stopped
}

export type ExecOptions = {
  timeoutMs: number
  outputBytes: number
  signal?: AbortSignal
}

export interface SandboxDriver {
  create(container: string): Promise<void>
  exec(
    container: string,
    command: string,
    options: ExecOptions,
  ): Promise<ExecResult>
  /** コンテナ内に残ったプロセスをすべて止める */
  reap(container: string): Promise<void>
  remove(container: string): Promise<void>
  list(): Promise<string[]>
}
