import type { PageCell, PageField, PageFlow } from './types'

type Take<Field = PageField> = { fields: Field[]; group?: string }
type NamedTake = Take<{ name: string }>

export const takesOf = ({
  actions,
  fields,
  group,
}: Pick<PageFlow, 'actions' | 'fields' | 'group'>): Take[] => [
  ...actions.filter((action) => action.kind === 'extract'),
  { fields, group },
]

export const keysOf = ({ fields, group }: NamedTake): string[][] =>
  fields.map(({ name }) => (group === undefined ? [name] : [group, name]))

// そのままつながない: 直下の「a.b」と、a の中の b が同じ表記になる
export const pathOf = (key: string[]): string =>
  key.map((name) => name.replace(/[\\.]/g, '\\$&')).join('.')

export function repeatedKeys(takes: NamedTake[]): string[][] {
  const groups = takes.flatMap(({ fields, group }) =>
    group !== undefined && fields.length ? [group] : [],
  )
  const seen = new Set<string>()
  const repeated = new Map<string, string[]>()
  for (const key of [...[...new Set(groups)].map((group) => [group]), ...takes.flatMap(keysOf)]) {
    const id = JSON.stringify(key)
    if (seen.has(id)) repeated.set(id, key)
    seen.add(id)
  }
  return [...repeated.values()]
}

export const toCell = ({ name, css, many, required }: PageCell): PageCell => ({
  name,
  css,
  ...(many === true && { many }),
  ...(required === true && { required }),
})

const trimField = ({ name, css, list }: PageField): PageField => ({
  name: name.trim(),
  css,
  ...(list && {
    list: {
      ...list,
      cells: list.cells.map((cell) =>
        toCell({ ...cell, name: list.plain ? '' : cell.name.trim() }),
      ),
    },
  }),
})

export const trimTake = ({ fields, group }: Take) => ({
  fields: fields.map(trimField),
  ...(group !== undefined && { group: group.trim() }),
})
