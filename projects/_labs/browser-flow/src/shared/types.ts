export type Values = Record<string, string | number>

export type Run = {
  flowId: string
  steps: string[]
  step: number | null
  status: 'running' | 'succeeded' | 'failed'
  startedAt: string
  finishedAt: string | null
  error: string | null
  hasScreenshot: boolean
}

export type FlowRecord = {
  lastRun: Run | null
  lastSuccess: { values: Values; finishedAt: string } | null
}

export type FlowSummary = FlowRecord & {
  id: string
  name: string
  description: string
  missingSecrets: string[]
}

export type FlowProblem = { file: string; message: string }

export type FlowList = { flows: FlowSummary[]; problems: FlowProblem[] }
