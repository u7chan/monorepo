import type { PageField } from './types'

export const placesOf = (fields: PageField[]) => ({
  saved: fields.filter(({ list }) => !list).map(({ css }) => css),
  lists: fields.flatMap(({ css, list }) =>
    list
      ? [
          {
            css,
            skip: list.skip,
            limit: list.limit,
            cells: list.cells.map((cell) => ({
              css: cell.css,
              many: !!cell.many,
              ...(cell.required && { required: true }),
            })),
          },
        ]
      : [],
  ),
})
