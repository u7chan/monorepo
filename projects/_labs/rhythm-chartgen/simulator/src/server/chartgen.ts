import { existsSync } from "node:fs"
import { resolve } from "node:path"
import type { BuildOptions } from "../shared/contract"

const DEFAULT_TIMEOUT_MS = 180_000

export class ChartgenCommandError extends Error {
  readonly status: 400 | 500

  constructor(message: string, status: 400 | 500 = 500) {
    super(message)
    this.name = "ChartgenCommandError"
    this.status = status
  }
}

export type ChartgenRunner = {
  build(
    audioPath: string,
    outputDir: string,
    options?: BuildOptions,
  ): Promise<void>
  demo(outputPath: string): Promise<void>
}

export function resolveChartgenBin(explicit?: string): string {
  if (explicit) return explicit
  if (process.env.CHARTGEN_BIN) return process.env.CHARTGEN_BIN
  const localVenv = resolve(import.meta.dir, "../../../.venv/bin/chartgen")
  if (existsSync(localVenv)) return localVenv
  return "chartgen"
}

export function createChartgenRunner(
  explicitBin?: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): ChartgenRunner {
  let queue: Promise<unknown> = Promise.resolve()

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    // librosa の同時解析でメモリが跳ねて落ちないように 1 件ずつ実行する
    const next = queue.then(task, task)
    queue = next.catch(() => {})
    return next
  }

  async function run(args: string[]): Promise<void> {
    const bin = resolveChartgenBin(explicitBin)
    let proc: ReturnType<typeof Bun.spawn>
    try {
      proc = Bun.spawn([bin, ...args], {
        stdout: "pipe",
        stderr: "pipe",
      })
    } catch (error) {
      throw new ChartgenCommandError(
        `chartgen を起動できませんでした（${bin}）: ${error instanceof Error ? error.message : String(error)}`,
        500,
      )
    }

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      proc.kill()
    }, timeoutMs)

    try {
      const [exitCode, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stderr as ReadableStream).text(),
      ])
      if (timedOut) {
        throw new ChartgenCommandError(
          "解析がタイムアウトしました。短い音源で試すか、少し待ってからやり直してください。",
          500,
        )
      }
      if (exitCode !== 0) {
        const cleaned = extractErrorMessage(stderr)
        throw new ChartgenCommandError(
          cleaned.message,
          cleaned.isUserError ? 400 : 500,
        )
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    build(audioPath, outputDir, options = {}) {
      const args = ["build", audioPath, "-o", outputDir]
      // 負のオフセットを argparse が別フラグと誤認しないよう = で渡す
      if (options.bpm !== undefined) args.push(`--bpm=${options.bpm}`)
      if (options.offsetMs !== undefined)
        args.push(`--offset=${options.offsetMs}`)
      if (options.timeSignature !== undefined)
        args.push(`--time-signature=${options.timeSignature}`)
      if (options.seed !== undefined) args.push(`--seed=${options.seed}`)
      return enqueue(() => run(args))
    },

    demo(outputPath) {
      return enqueue(() => run(["demo", "-o", outputPath]))
    },
  }
}

function extractErrorMessage(stderr: string): {
  message: string
  isUserError: boolean
} {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const userLine = lines.findLast((line) => line.startsWith("エラー:"))
  if (userLine) {
    return {
      message: userLine.replace(/^エラー:\s*/, ""),
      isUserError: true,
    }
  }
  const usageLine = lines.findLast((line) => line.includes("error:"))
  if (usageLine) {
    return {
      message: usageLine.replace(/^.*error:\s*/, ""),
      isUserError: true,
    }
  }
  const last = lines.at(-1)
  return {
    message: last
      ? `譜面生成に失敗しました: ${last}`
      : "譜面生成に失敗しました",
    isUserError: false,
  }
}
