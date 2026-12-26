import { parsePlan, type Plan } from "@arrange/patterns/plan"
import { InputError } from "@arrange/shape"
import type { Chart } from "@arrange/tools/contract"
import { evaluatePlan } from "@arrange/tools/evaluate"
import type { Phrase } from "@arrange/tools/phrase"
import type { Candidate } from "../tools/song"

export type Method = "C" | "D" | "E" | "G"

export function features(phrase: Phrase) {
  const gaps = (edge: Phrase["before"]) =>
    edge.map((note) => note?.gapMs ?? null)
  return {
    ppq: phrase.ppq,
    timeSignature: phrase.timeSignature,
    jackGapMs: phrase.jackGapMs,
    before: gaps(phrase.before),
    after: gaps(phrase.after),
    requiredKeys: Object.fromEntries(
      phrase.slots.map((s) => [s.index, s.noteCount]),
    ),
    slots: phrase.slots.map(
      ({
        index,
        offsetTicks,
        gapMs,
        noteCount,
        strength,
        importance,
        bands,
        lanes,
      }) => [
        index,
        offsetTicks,
        gapMs,
        noteCount,
        strength,
        importance,
        bands.low,
        bands.mid,
        bands.high,
        lanes,
      ],
    ),
  }
}

export class Trial {
  readonly input
  readonly attempts: { intent: string | null; violations: unknown[] }[] = []
  private draft?: Plan
  accepted?: Candidate

  constructor(
    readonly method: Method,
    private original: Chart,
    private phrase: Phrase,
  ) {
    this.input = features(phrase)
  }

  propose(intent: unknown, placement: unknown) {
    if (this.accepted || (this.method !== "E" && this.attempts.length))
      throw new Error("closed")
    this.draft = undefined
    const attempt = {
      intent: typeof intent === "string" ? intent.trim() : null,
      violations: [] as unknown[],
    }
    this.attempts.push(attempt)
    try {
      if (!attempt.intent) throw new InputError("意図が必要です")
      const segments =
        this.method === "E"
          ? placement
          : [
              {
                pattern: "lanes",
                slots: [0, this.phrase.slots.length - 1],
                lanes: placement,
              },
            ]
      const plan = parsePlan({ version: 1, bars: this.phrase.bars, segments })
      if (!plan.segments.length) throw new InputError("配置が空です")
      const { report } = evaluatePlan(this.original, this.phrase, plan)
      attempt.violations = report.violations.map(
        ({ code, at, from, key, gapMs, boundary }) => ({
          code,
          slot: at?.slot,
          from: from?.slot,
          key,
          gapMs,
          boundary,
        }),
      )
      if (report.ok) this.draft = plan
    } catch (error) {
      if (!(error instanceof InputError)) throw error
      attempt.violations = [{ code: "invalid-plan", message: error.message }]
    }
    return {
      id: this.attempts.length,
      ok: !!this.draft,
      next: this.draft
        ? "合格。この id で今すぐ submit を呼ぶこと。"
        : "違反を直して再試作",
      violations: attempt.violations,
    }
  }

  submit(id: number) {
    if (!this.draft || id !== this.attempts.length || this.accepted)
      return false
    const result = evaluatePlan(this.original, this.phrase, this.draft)
    if (!result.report.ok) return false
    this.accepted = { method: this.method, plan: this.draft, ...result }
    return true
  }
}
