export const CONTRACT_VERSION = 1
export const LANES = 4
export const DIFFICULTIES = ["easy", "normal", "expert"] as const
export const AUDIO_EXTENSIONS = [".wav", ".flac", ".ogg", ".mp3"] as const

export type Difficulty = (typeof DIFFICULTIES)[number]

export type BuildOptions = {
  bpm?: number
  offsetMs?: number
  timeSignature?: string
  seed?: number
}

export type Timing = {
  ppq: number
  tempoMap: { tick: number; bpm: number }[]
  timeSignature: [beats: number, unit: number]
}

type Source = {
  version: typeof CONTRACT_VERSION
  audio: { durationMs: number; offsetMs: number }
  timing: Timing
}

export type Chart = Source & {
  difficulty: Difficulty
  laneCount: number
  notes: {
    tick: number
    lane: number
    type: "tap"
    sourceEventIds: string[]
  }[]
  generation?: { settings?: { seed?: number } }
}

export type Master = Source & {
  events: { id: string; timeMs: number; tick: number; importance: number }[]
  analysis?: {
    settings?: {
      bpm: number | null
      offsetMs: number | null
    }
  }
}

export type SongSummary = {
  id: string
  audioFile: string
  durationMs: number
  bpm: number
  seed?: number
  noteCounts: Partial<Record<Difficulty, number>>
}

export function parseChart(data: unknown): Chart {
  const chart = checkVersion<Chart>(data)
  if (chart.laneCount !== LANES) {
    throw new Error(`${LANES} レーンの譜面だけに対応しています`)
  }
  return chart
}

export function parseMaster(data: unknown): Master {
  return checkVersion<Master>(data)
}

function checkVersion<T extends Source>(data: unknown): T {
  const version = (data as Partial<Source> | null)?.version
  if (version !== CONTRACT_VERSION) {
    throw new Error(`対応していない JSON です（version: ${version}）`)
  }
  return data as T
}
