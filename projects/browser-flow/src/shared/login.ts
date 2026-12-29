import type { PageAction, PageFlow } from './types'

export const operationsOf = (actions: PageAction[]): PageAction[] =>
  actions.map((action) =>
    action.kind === 'click' ? { kind: action.kind, target: action.target } : action,
  )

export const sourceOfValues = ({ url, actions, fields, group }: PageFlow) => [
  url,
  operationsOf(actions),
  fields,
  group,
]
