import { arrangementRanges } from "../../shared/ranges"
import { planAutomatically } from "./patterns/auto"
import {
  alternatingPlan,
  adjustDensity,
  agentPlan,
  agentOptions,
  balanceOptions,
  balancePrompt,
} from "./patterns/balance"
import { rollCandidate } from "./roll"
import { InputError } from "./shape"
import {
  checkOriginal,
  parseChart,
  parseMaster,
  type Chart,
  type Master,
} from "./tools/contract"
import { evaluatePlan } from "./tools/evaluate"
import { extractPhrase, type BarRange, type Phrase } from "./tools/phrase"
import { createTimeline } from "./tools/timeline"

export type Choose = (prompt: string, signal: AbortSignal) => Promise<unknown>

export function openCode(key: string): Choose {
  return async (prompt, signal) => {
    try {
      const response = await fetch(
        "https://opencode.ai/inference/go/openai/v1/chat/completions",
        {
          method: "POST",
          redirect: "error",
          headers: {
            "x-opencode-session": crypto.randomUUID(),
            Authorization: "Bearer " + key,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
          body: JSON.stringify({
            model: "deepseek-v4.1-flash",
            thinking: { type: "disabled" },
            max_tokens: 1024,
            messages: [{ role: "user", content: prompt }],
          }),
        },
      )
      if (!response.ok) throw new Error()
      const answer = (await response.json()).choices[0]
      if (answer.finish_reason !== "stop") throw new Error()
      return JSON.parse(
        answer.message.content.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""),
      ).choices
    } catch {
      throw new InputError(
        "AI の応答を取得できませんでした。接続とキー設定を確認してください。",
      )
    }
  }
}

function restoreRolls(master: Master, chart: Chart, phrase: Phrase) {
  const timeline = createTimeline(chart)
  const step = phrase.ppq / 4
  const onsets = new Set(master.events.map((e) => e.tick))
  const used = new Set(chart.notes.map((n) => n.tick))
  let rolls = 0
  for (
    let tick = phrase.start.tick;
    tick + 8 * step <= phrase.end.tick;
    tick += timeline.ticksPerBeat
  ) {
    const ticks = Array.from({ length: 8 }, (_, i) => tick + i * step)
    if (!ticks.every((t) => onsets.has(t)) || ticks.every((t) => used.has(t)))
      continue
    const { bar, beat } = timeline.locate(tick)
    try {
      chart = rollCandidate({ master, chart }, phrase, bar + ":" + beat).chart
      rolls++
      tick += timeline.ticksPerBeat
    } catch (error) {
      if (!(error instanceof InputError)) throw error
    }
  }
  return { chart, rolls }
}

export async function generateArrangement(
  masterData: unknown,
  chartData: unknown,
  body: unknown,
  choose: Choose | undefined,
  signal: AbortSignal,
) {
  if (!body || typeof body !== "object")
    throw new InputError("生成条件を指定してください")
  const {
    mode,
    start,
    rolls,
    end,
    notes,
    instruction = "",
  } = body as Record<string, unknown>
  if (
    (mode !== "pattern" && mode !== "ai") ||
    typeof rolls !== "boolean" ||
    typeof start !== "number" ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    typeof instruction !== "string" ||
    instruction.length > 1000 ||
    (end !== undefined &&
      (!start ||
        typeof end !== "number" ||
        !Number.isSafeInteger(end) ||
        end - start < 3 ||
        end - start > 7))
  )
    throw new InputError("対象の小節と生成方式を確認してください")
  if (mode === "ai" && !choose)
    throw new InputError("AI キーが設定されていません")
  const master = parseMaster(masterData)
  const original = parseChart(chartData)
  let chart =
    notes === undefined ? original : parseChart({ ...original, notes })
  checkOriginal(chart, master)
  const timeline = createTimeline(chart)
  const bar = timeline.ticksPerBar
  const last = Math.max(
    4,
    Math.floor((original.notes.at(-1)?.tick ?? 0) / bar) + 1,
  )
  const ranges: BarRange[] = start
    ? [[start, typeof end === "number" ? end : start + 3]]
    : arrangementRanges(last)
  const density = Array<number>(Math.min(last, 4096)).fill(0)
  for (const note of original.notes) {
    const i = Math.floor(note.tick / bar)
    if (i < density.length) density[i] = density[i]! + 1
  }
  let restored = 0,
    calls = 0,
    fallback = 0
  for (const bars of ranges) {
    signal.throwIfAborted()
    if (
      (!start || end !== undefined) &&
      !chart.notes.some(
        (n) => n.tick >= (bars[0] - 1) * bar && n.tick < bars[1] * bar,
      )
    )
      continue
    const phrase = extractPhrase({ chart, master }, bars)
    const base = planAutomatically(chart, phrase)
    const groups = balanceOptions(phrase, base)
    let plan = alternatingPlan(phrase, groups)
    let choices: unknown
    if (mode === "ai" && choose) {
      const options = agentOptions(chart, phrase, groups)
      choices = await choose(
        balancePrompt(phrase, options, instruction, density),
        signal,
      )
      signal.throwIfAborted()
      calls++
      const selected = agentPlan(phrase, options, choices)
      if (!selected) throw new InputError("AI の選択が候補と一致しません")
      plan = selected
    }
    let result = evaluatePlan(chart, phrase, plan)
    if (!result.report.ok) {
      result = evaluatePlan(chart, phrase, base)
      fallback++
    }
    if (!result.report.ok) throw new InputError("運指検査に合格しませんでした")
    chart = adjustDensity(result.chart, phrase, groups, choices)
    if (rolls && !(Array.isArray(choices) && choices.includes("light"))) {
      const adjusted = restoreRolls(master, chart, phrase)
      chart = adjusted.chart
      restored += adjusted.rolls
    }
  }
  return { chart, restored, calls, fallback }
}
