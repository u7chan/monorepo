export type Values = Record<string, string | number>

export type StepLog = { ms: number | null; details: string[] }

export type Run = {
  flowId: string
  steps: string[]
  step: number | null
  status: 'running' | 'succeeded' | 'failed'
  startedAt: string
  finishedAt: string | null
  error: string | null
  hasScreenshot: boolean
  log?: StepLog[]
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
  editable: PageFlow | null
}

export type PageText = {
  text: string
  css: string
  x: number
  y: number
  width: number
  height: number
}

export type PageView = {
  title: string
  width: number
  height: number
  cropped: boolean
  image: string
  texts: PageText[]
  saved: { css: string; text: string | null }[]
}

export type PageFlow = {
  url: string
  name: string
  fields: { name: string; css: string }[]
}

export type FlowChange = { before: PageFlow; after: PageFlow }

export type FlowProblem = { file: string; message: string }

export type FlowList = { flows: FlowSummary[]; problems: FlowProblem[] }
