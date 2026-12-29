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

export function describeResult(result: CommandResult, fresh: boolean) {
  const notes = [
    fresh && "新しい空の作業領域で実行しました。以前のファイルはありません",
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

/** 操作先は呼び出し側が固定し、LLM にはコマンドだけを決めさせる */
export function createBashTool(
  client: SandboxClient,
  key: SessionKey,
): AgentTool<typeof parameters> {
  return {
    name: "bash",
    label: "bash",
    description:
      "隔離された作業領域 /workspace でコマンドを実行する。通信はできない。コマンドが終わると、バックグラウンドのプロセスも止まる。しばらく使わないと、ファイルは消える。",
    parameters,
    executionMode: "sequential",
    async execute(_, { command }, signal) {
      const run = async (fresh: boolean) => {
        const result = await client.exec(key, command, signal)
        return {
          content: [
            { type: "text" as const, text: describeResult(result, fresh) },
          ],
          details: undefined,
        }
      }
      try {
        return await run(false)
      } catch (error) {
        if (!(error instanceof ControllerError)) throw error
        if (error.reason !== "no-sandbox") throw error
      }
      try {
        await client.create(key, signal)
      } catch (error) {
        if (error instanceof ControllerError && error.reason === "limit")
          throw new Error(
            "同時に使える作業領域の上限に達しています。時間をおいて試すよう、利用者に伝えてください。",
            { cause: error },
          )
        throw error
      }
      return run(true)
    },
  }
}
