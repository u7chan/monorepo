import type { McpServer } from "@modelcontextprotocol/server"
import * as z from "zod/v4"

export type Wait = (ms: number, signal: AbortSignal) => Promise<void>

export function registerProcessStepsTool(server: McpServer, wait: Wait) {
  server.registerTool(
    "process_steps",
    {
      description:
        "時間のかかる処理を模擬し、進捗を通知しながら完了後に結果を返す（非同期ツール）",
      inputSchema: z.object({
        steps: z.number().int().min(1).max(10).default(5),
        intervalMs: z.number().int().min(100).max(3000).default(1000),
      }),
    },
    async ({ steps, intervalMs }, ctx) => {
      const { signal, _meta, notify } = ctx.mcpReq
      const progressToken = _meta?.progressToken

      for (let step = 1; step <= steps; step++) {
        await wait(intervalMs, signal)
        if (progressToken !== undefined) {
          await notify({
            method: "notifications/progress",
            params: {
              progressToken,
              progress: step,
              total: steps,
              message: `${step}/${steps} 完了`,
            },
          })
        }
      }

      return {
        content: [{ type: "text", text: `${steps} ステップの処理が完了` }],
      }
    },
  )
}
