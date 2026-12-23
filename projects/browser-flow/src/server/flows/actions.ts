import type { PageAction } from '../../shared/types'
import { FlowDefinitionError, parseStep, type Step } from './definition'

export function actionSource(action: PageAction) {
  const { by: _, ...place } = Object(action.target) as PageAction['target']
  return action.kind === 'fill'
    ? { fill: { ...place, value: action.text } }
    : { [action.kind]: place }
}

export function toAction(step: Step): PageAction | null {
  if (step.kind === 'click') return step
  if (step.kind !== 'fill' || step.input.from !== 'value') return null
  return { kind: 'fill', target: step.target, text: step.input.text }
}

export function readActions(value: unknown): PageAction[] | null {
  if (!Array.isArray(value)) return null
  try {
    const actions = value.map((action) => toAction(parseStep(actionSource(Object(action)), 0, '')))
    return actions.every((action) => action !== null) ? actions : null
  } catch (error) {
    if (error instanceof FlowDefinitionError) return null
    throw error
  }
}
