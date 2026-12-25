import type { McpServer } from "@modelcontextprotocol/server"
import * as z from "zod/v4"

const operations = {
  add: (a: number, b: number) => a + b,
  subtract: (a: number, b: number) => a - b,
  multiply: (a: number, b: number) => a * b,
  divide: (a: number, b: number) => a / b,
}

export function registerCalculateTool(server: McpServer) {
  server.registerTool(
    "calculate",
    {
      description: "2 つの数値を四則演算し、結果をすぐに返す（同期ツール）",
      inputSchema: z.object({
        operation: z.enum(["add", "subtract", "multiply", "divide"]),
        a: z.number(),
        b: z.number(),
      }),
    },
    ({ operation, a, b }) => {
      if (operation === "divide" && b === 0) {
        return {
          content: [{ type: "text", text: "0 で割ることはできません" }],
          isError: true,
        }
      }
      return {
        content: [{ type: "text", text: String(operations[operation](a, b)) }],
      }
    },
  )
}
