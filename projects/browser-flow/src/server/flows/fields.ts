import type { PageField } from '../../shared/types'

const isString = (value: unknown): value is string => typeof value === 'string'

export const isLimit = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0

export function readFields(value: unknown): PageField[] | null {
  if (!Array.isArray(value)) return null
  const fields = value.map((field: PageField | null): PageField | null => {
    const { name, css, list } = field ?? {}
    if (!isString(name) || !isString(css)) return null
    if (list === undefined) return { name, css }
    const { limit = null, cells } = list ?? {}
    if (limit !== null && !isLimit(limit)) return null
    if (!Array.isArray(cells) || !cells.length) return null
    if (!cells.every((cell) => isString(cell?.name) && isString(cell?.css))) return null
    return { name, css, list: { limit, cells: cells.map(({ name, css }) => ({ name, css })) } }
  })
  return fields.every((field) => field !== null) ? fields : null
}
