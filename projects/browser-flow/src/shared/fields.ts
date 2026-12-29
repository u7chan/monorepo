import type { PageField, PageFlow } from './types'

export const fieldsOf = ({
  actions,
  fields,
}: Pick<PageFlow, 'actions' | 'fields'>): PageField[] => [
  ...actions.flatMap((action) => (action.kind === 'extract' ? action.fields : [])),
  ...fields,
]
