import { resolve } from "node:path"
import { ChartgenCommandError } from "./chartgen"

export const lab = resolve(import.meta.dir, "../../../lab")

export async function extractMelody(audio: string) {
  const python = process.env.MELODY_PYTHON
  // Python 3.15 用の ONNX Runtime がないため通常の解析環境と分ける
  const command = python
    ? [python]
    : ["uv", "run", "--frozen", "--python", "3.14", "--group", "lab", "python"]
  const proc = Bun.spawn([...command, "lab/extract.py", audio], {
    cwd: resolve(lab, ".."),
    env: {
      ...process.env,
      UV_PROJECT_ENVIRONMENT: ".melody-env",
      OPENBLAS_NUM_THREADS: "1",
      OMP_NUM_THREADS: "1",
    },
    stdout: "pipe",
    stderr: "inherit",
    timeout: 165000,
  })
  const [status, data] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
  ])
  if (status !== 0)
    throw new ChartgenCommandError(
      "主旋律を解析できませんでした。音源と解析環境を確認してください。",
    )
  return JSON.parse(data)
}
