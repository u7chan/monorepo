import { expandPlan } from "../patterns/expand"
import { checkPlan, type Plan } from "../patterns/plan"
import { type Report, validate } from "../validator/validate"
import type { Chart } from "./contract"
import type { Phrase } from "./phrase"
import { applyPlacement } from "./placement"

export type Evaluation = { chart: Chart; report: Report }

export function evaluatePlan(
  original: Chart,
  phrase: Phrase,
  plan: Plan,
): Evaluation {
  checkPlan(plan, phrase)
  const chart = applyPlacement(original, phrase, expandPlan(phrase, plan))
  return {
    chart,
    report: validate({
      original,
      candidate: chart,
      phrase,
      exceptions: plan.jackExceptions,
    }),
  }
}
