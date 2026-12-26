import { arrange, type BalanceOptions } from "../patterns/balance"
import { InputError, isRecord } from "../shape"
import type { Chart } from "../tools/contract"
import type { Phrase } from "../tools/phrase"
import { Trial, type Method } from "./trial"

export const provider = "opencode-go"
export const modelId = "deepseek-v4.1-flash"
export const maxTokens = 8192
export const timeoutMs = 120_000

export const efforts = ["none", "low", "high", "max"] as const
export type Effort = (typeof efforts)[number]
export const defaultEffort: Effort = "high"

export function parseEffort(value: string = defaultEffort): Effort {
  const normalized = value.toLowerCase()
  if (normalized === "off") return "none"
  const effort = efforts.find((level) => level === normalized)
  if (!effort)
    throw new InputError(
      "--effort は " + efforts.join(" / ") + " から選んでください",
    )
  return effort
}

export class ModelFailure extends Error {
  constructor(
    readonly code:
      "output-limit" | "model-unavailable" | "auth" | "provider" | "inference",
  ) {
    super(code)
  }
}

export type Driver = (
  trial: Trial,
  prompt: string,
  signal: AbortSignal,
  begin: () => void,
  usage: (input: number, output: number) => void,
  effort: Effort,
) => Promise<string>

async function knowledge() {
  const files = [
    "SKILL.md",
    "references/patterns.md",
    "references/hand-load.md",
  ]
  return (
    await Promise.all(
      files.map((file) =>
        Bun.file(
          new URL(
            "../../../rhythm-chartgen/skills/chart-mapping/" + file,
            import.meta.url,
          ),
        ).text(),
      ),
    )
  ).join("\n")
}

const instructions = `4鍵 EXPERT の配置を設計する。鍵は左から D F J K (0〜3)。帯域だけで楽器・旋律を断定しない。
slots の列は番号、相対tick、直前とのms、同時押し数、強度、重要度、低中高域、元のレーン番号配列。
各番号の打鍵数を保ち（1なら1文字、2なら異なる2文字）、同じ鍵は jackGapMs 以上空ける。before/after は区間の最初/最後の打鍵から各鍵の区間外の打鍵までのms。例外なし。意図は日本語一文。 `

export async function runModel(
  method: Method,
  original: Chart,
  phrase: Phrase,
  driver: Driver | null,
  cancel: AbortSignal,
  effort: Effort = defaultEffort,
  groups?: BalanceOptions,
) {
  const started = performance.now()
  const trial = new Trial(method, original, phrase)
  const maxCalls = method === "E" ? 10 : 1
  const deadline = AbortSignal.timeout(timeoutMs)
  const signal = AbortSignal.any([deadline, cancel])
  let limitReached = false
  let status = "failed"
  let failureCode = "unexpected"
  let calls = 0,
    inputTokens = 0,
    outputTokens = 0,
    measured = 0
  let choices: string[] | undefined
  let skillHash: string | null = null
  function begin() {
    signal.throwIfAborted()
    if (trial.accepted) throw new Error("submitted")
    if (calls >= maxCalls) {
      limitReached = true
      throw new Error("call limit")
    }
    calls++
  }
  function usage(input: number, output: number) {
    if (input + output > 0) {
      measured++
      inputTokens += input
      outputTokens += output
    }
  }
  try {
    if (
      method === "G" &&
      !groups?.some(
        (g) => g.occurrence > 1 && new Set(Object.values(g.options)).size > 1,
      )
    )
      status = "no-choice"
    else if (!driver) status = "unconfigured"
    else {
      const skill = method === "C" || method === "G" ? "" : await knowledge()
      if (skill)
        skillHash = new Bun.CryptoHasher("sha256").update(skill).digest("hex")
      const task =
        method === "E"
          ? "phrase で区間取得、trial で試作と検査、違反時は修正して再試作。合格したら submit で最新の id を提出する。順番に実行。"
          : '全番号を1回ずつ指定する。JSON {"intent":"意図","lanes":{"0":"DJ","1":"F", ...}} だけを返す。\n' +
            JSON.stringify(trial.input)
      const answer = await driver(
        trial,
        method === "G"
          ? balancePrompt(phrase, groups!)
          : [instructions, skill, task].join("\n"),
        signal,
        begin,
        usage,
        effort,
      )
      if (method !== "E") {
        choices = proposeDirect(
          trial,
          answer,
          method === "G" ? groups : undefined,
        )
        trial.submit(1)
      }
      status = trial.accepted ? "accepted" : "invalid"
    }
  } catch (error) {
    if (trial.accepted) status = "accepted"
    else if (error instanceof ModelFailure) {
      if (error.code === "output-limit") status = error.code
      else failureCode = error.code
    }
  }
  if (limitReached) status = "limit"
  if (signal.aborted) status = cancel.aborted ? "interrupted" : "timeout"
  const complete = measured === calls
  const record = {
    method,
    provider,
    model: modelId,
    bars: phrase.bars,
    skillHash,
    status,
    ...(status === "failed" && { failureCode }),
    maxCalls,
    timeoutMs,
    calls,
    elapsedMs: Math.round(performance.now() - started),
    inputTokens: complete ? inputTokens : null,
    outputTokens: complete ? outputTokens : null,
    costUsd: null,
    effort,
    thinking: effort === "none" ? "disabled" : "enabled",
    maxTokens,
    ...(choices && { choices }),
    attempts: trial.attempts,
    corrections: Math.max(0, trial.attempts.length - 1),
  }
  return {
    record,
    candidate: status === "accepted" ? trial.accepted : undefined,
  }
}

function balancePrompt(phrase: Phrase, groups: BalanceOptions) {
  return (
    `4鍵 EXPERT。左手DF、右手JK。半小節ごとに反復の覚えやすさと変化、左右の負荷、アクセント、次への接続を考慮。half は区間内の半小節番号、first は同じリズムの初出。rhythm は相対tickと打鍵数、accents は重要度。各初出は固定。occurrence が2以上の箇所だけ順に keep（方式B）、repeat（初出を再使用）、mirror（初出の左右反転）から選ぶ。左右の総打数と連続負荷を抑え、同じ鍵の間隔を守る。before/afterはDFJK順に区間端の打鍵から区間外までのms。JSON {"intent":"日本語で選択理由","choices":["mirror","repeat"]} のみ。choices は必ず${groups.filter((g) => g.occurrence > 1).length}件。
` +
    JSON.stringify({
      ppq: phrase.ppq,
      timeSignature: phrase.timeSignature,
      jackGapMs: phrase.jackGapMs,
      before: phrase.before.map((n) => n?.gapMs ?? null),
      after: phrase.after.map((n) => n?.gapMs ?? null),
      gapsMs: phrase.slots.map((s) => s.gapMs),
      groups,
    })
  )
}

function proposeDirect(trial: Trial, answer: string, groups?: BalanceOptions) {
  let result
  try {
    const text = answer.trim()
    const fence = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text)
    result = JSON.parse(fence?.[1] ?? text)
  } catch {
    trial.attempts.push({
      intent: null,
      violations: [{ code: "invalid-json" }],
    })
    return
  }
  if (groups) {
    const placement = arrange(groups, result?.choices)
    trial.propose(result?.intent, placement)
    return placement ? (result.choices as string[]) : undefined
  }
  const lanes = result?.lanes
  const ordered =
    isRecord(lanes) && Object.keys(lanes).length === trial.input.slots.length
      ? trial.input.slots.map((_, index) => lanes[index])
      : []
  trial.propose(
    result?.intent,
    ordered.every((keys) => typeof keys === "string" && /^[DFJK]+$/.test(keys))
      ? ordered.join(" ")
      : null,
  )
}
