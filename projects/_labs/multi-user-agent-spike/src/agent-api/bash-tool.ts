import type { AgentTool } from "@earendil-works/pi-agent-core"
import { obj, str } from "@earendil-works/pi-schema"
import type { CommandResult, SessionKey } from "../controller/controller"
import { ControllerError, type SandboxClient } from "./controller-client"

const maxChars = 16_000
const parameters = obj({
  command: str({ description: "bash -c で実行するコマンド" }),
})

function shorten(text: string) {
  if (text.length <= maxChars) return text
  const half = maxChars / 2
  return `${text.slice(0, half)}\n[${text.length - maxChars} 文字を省略]\n${text.slice(-half)}`
}

const stoppedNotes = {
  timeout: "時間切れで停止しました",
  output: "出力が多すぎるため停止しました",
  aborted: "中断されました",
}

export function describeResult(result: CommandResult, recreated: boolean) {
  const notes = [
    recreated && "作業領域を作り直しました。以前のファイルはありません",
    result.stopped
      ? stoppedNotes[result.stopped]
      : `終了コード ${result.exitCode}`,
    result.sandbox === "discarded" &&
      "作業領域は破棄されました。ファイルは残っていません",
  ].filter(Boolean)
  return [
    result.stdout && shorten(result.stdout),
    result.stderr && `[stderr]\n${shorten(result.stderr)}`,
    ...notes.map((note) => `[${note}]`),
  ]
    .filter(Boolean)
    .join("\n")
}

function minutes(ms: number) {
  return Math.max(1, Math.ceil(ms / 60_000))
}

/** 作業領域を使えない理由と、どうすれば使えるか */
export function explain(error: unknown): string {
  if (!(error instanceof ControllerError))
    return "作業領域を管理するサービス（agent-sandbox-controller）につながりません。管理者による確認が必要です。"
  switch (error.reason) {
    case "limit":
      return `全員で使う作業領域がすべて使用中です。最短で約 ${minutes(error.retryAfterMs ?? 0)} 分後に空きます。`
    case "user-limit":
      return "あなたの作業領域は、すべて別のスレッドでコマンドを実行中です。どれかが終わってから、もう一度送ってください。"
    case "busy":
      return "この作業領域は、作成・実行・片付けの途中です。少し待って、もう一度送ってください。"
    default:
      return `作業領域の操作に失敗しました（${error.status} ${error.reason}）。管理者による確認が必要です。`
  }
}

/** 操作先は呼び出し側が固定し、LLM にはコマンドだけを決めさせる */
export function createBashTool(
  client: SandboxClient,
  key: SessionKey,
  notice: (text: string) => void,
): AgentTool<typeof parameters> {
  const exec = async (command: string, signal?: AbortSignal) => {
    try {
      return {
        result: await client.exec(key, command, signal),
        recreated: false,
      }
    } catch (error) {
      if (!(error instanceof ControllerError) || error.reason !== "no-sandbox")
        throw error
    }
    const { recreated, evicted } = await client.create(key, signal)
    if (evicted)
      notice(
        "作業領域の上限に達したため、あなたの別のスレッドの作業領域を片付けました。そちらのファイルは消えています。",
      )
    if (recreated)
      notice(
        "このスレッドの以前の作業領域は片付けられていたため、空の状態から始めました。",
      )
    return { result: await client.exec(key, command, signal), recreated }
  }
  return {
    name: "bash",
    label: "bash",
    description:
      "隔離された作業領域 /workspace でコマンドを実行する。通信はできない。コマンドが終わると、バックグラウンドのプロセスも止まる。しばらく使わないと、ファイルは消える。",
    parameters,
    executionMode: "sequential",
    async execute(_, { command }, signal) {
      try {
        const { result, recreated } = await exec(command, signal)
        if (result.sandbox === "discarded")
          notice(
            "コマンドを止めきれなかったため、作業領域を破棄しました。ファイルは消えています。",
          )
        return {
          content: [{ type: "text", text: describeResult(result, recreated) }],
          details: undefined,
        }
      } catch (error) {
        if (signal?.aborted) throw error
        const reason = explain(error)
        notice(reason)
        throw new Error(reason, { cause: error })
      }
    },
  }
}
