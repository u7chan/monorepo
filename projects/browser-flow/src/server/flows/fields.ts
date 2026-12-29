import type { PageCell, PageField } from '../../shared/types'

const isString = (value: unknown): value is string => typeof value === 'string'

export const isGroup = (value: unknown): value is string | undefined =>
  value === undefined || isString(value)

export const isLimit = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0

export const toCell = ({ name, css, many }: PageCell): PageCell => ({
  name,
  css,
  ...(many === true && { many }),
})

export function readFields(value: unknown): PageField[] | null {
  if (!Array.isArray(value)) return null
  const fields = value.map((field: PageField | null): PageField | null => {
    const { name, css, list } = field ?? {}
    if (!isString(name) || !isString(css)) return null
    if (list === undefined) return { name, css }
    const { limit = null, cells, plain } = list ?? {}
    if (limit !== null && !isLimit(limit)) return null
    if (!Array.isArray(cells)) return null
    if (!cells.every((cell) => isString(cell?.name) && isString(cell?.css))) return null
    return {
      name,
      css,
      list: { limit, cells: cells.map(toCell), ...(plain === true && { plain }) },
    }
  })
  return fields.every((field) => field !== null) ? fields : null
}
