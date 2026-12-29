export type Target =
  | { by: 'label'; label: string }
  | { by: 'role'; role: string; name?: string }
  | { by: 'text'; text: string }
  | { by: 'css'; css: string }

export type PageOperation =
  | { kind: 'click'; target: Target; endsLogin?: true; retriesLogin?: true }
  | { kind: 'fill'; target: Target; text: string }
  | { kind: 'fill'; target: Target; credential: string }

export type PageMove = { kind: 'goto'; url: string }

export type PageAction =
  PageOperation | PageMove | { kind: 'extract'; fields: PageField[]; group?: string }

export type RowValue = string | null | string[]

export type Value = string | (RowValue | Record<string, RowValue>)[]

export type Values = Record<string, Value | Record<string, Value>>

export type Box = { x: number; y: number; width: number; height: number }

export type ShotMark = Box & { key?: string[] }

export type StepShot = {
  width: number
  height: number
  marks: ShotMark[]
  hiddenKeys?: string[][]
}

export type TakenDetail = { key: string; row?: number; source: string | null; image?: string }

export type StepDetail = string | TakenDetail

export type StepLog = { ms: number | null; details: StepDetail[]; shot?: StepShot }

export type Run = {
  id?: string
  flowId: string
  steps: string[]
  step: number | null
  status: 'running' | 'succeeded' | 'failed' | 'stopped'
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
  fields: string[]
  origin: string
  credentials: string[]
  missingCredentials: string[]
  agentAllowed: boolean
  keepsLogin: boolean
  definition: PageFlow
}

type Place = Box & { css: string }

export type PageRow = { css: string; index: number; cell: string; many?: string }

export type PageText = Place & { text: string; rows: PageRow[]; image?: true }

export type PageControl = Place & { kind: PageOperation['kind']; name: string; password: boolean }

export type PageGroup = { css: string; rows: (Box & { index: number })[] }

export type PageShot = {
  width: number
  height: number
  cropped: boolean
  settled: boolean
  image: string
  texts: PageText[]
  groups: PageGroup[]
  controls: PageControl[]
  chosen: Box | null
}

export type TakenValues = {
  saved: { css: string; text: string | null }[]
  lists: (RowValue[][] | null)[]
}

export type PageView = TakenValues & {
  title: string
  shots: PageShot[]
  actions: PageAction[]
  stopped: string | null
  midway: TakenValues[]
}

export type PageEvent =
  { resumed: number } | { shot: PageShot } | { view: Omit<PageView, 'shots'> } | { error: string }

export type PageCell = { name: string; css: string; many?: true; required?: true }

export type PageList = { skip?: number; limit: number | null; cells: PageCell[]; plain?: true }

export type PageField = { name: string; css: string; list?: PageList }

export type PageFlow = {
  url: string
  name: string
  description: string
  actions: PageAction[]
  fields: PageField[]
  group?: string
  screenshots: boolean
}

export type DraftStep = {
  kind: PageAction['kind']
  target: Target | null
  label: string
  text: string
  credential: string | null
  endsLogin?: true
  retriesLogin?: true
  fields?: PageField[]
  group?: string
}

export type DraftContent = {
  url: string
  name: string
  description: string
  steps: DraftStep[]
  fields: PageFlow['fields']
  group?: string
  screenshots: boolean
}

export type Draft = DraftContent & { id: string; savedAt: string; base: PageFlow | null }

export type FlowChange = { before: PageFlow; after: PageFlow }

export type FlowPreview = {
  name: string
  description: string
  origin: string
  steps: string[]
  retriesAfter: number | null
  credentials: string[]
}

export type FlowProblem = { file: string; message: string }

export type CredentialKey = { origin: string; name: string }

export type FlowList = {
  flows: FlowSummary[]
  drafts: Draft[]
  problems: FlowProblem[]
  credentials: (CredentialKey & { owner: string })[]
  secretKeyProblem: string | null
  mcpTokenIssuedAt: string | null
}
