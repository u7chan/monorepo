import type { PageAction } from '../../shared/types'
import { FlowDefinitionError, parseStep, type Step } from './definition'

export function actionSource(action: PageAction) {
  const { by: _, ...place } = Object(action.target) as PageAction['target']
  if (action.kind !== 'fill') return { [action.kind]: place }
  return 'credential' in action
    ? { fill: { ...place, credential: action.credential } }
    : { fill: { ...place, value: action.text } }
}

export function toAction(step: Step): PageAction | null {
  if (step.kind === 'click') return step
  if (step.kind !== 'fill' || step.input.from === 'secret') return null
  const { target, input } = step
  return input.from === 'value'
    ? { kind: 'fill', target, text: input.text }
    : { kind: 'fill', target, credential: input.name }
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
