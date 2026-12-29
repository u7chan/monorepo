import type { PageAction } from './types'

export const operationsOf = (actions: PageAction[]): PageAction[] =>
  actions.map((action) =>
    action.kind === 'click' ? { kind: action.kind, target: action.target } : action,
  )
