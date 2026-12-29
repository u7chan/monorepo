import { validator } from 'hono/validator'
import type { PageAction } from '../../shared/types'
import { readActions } from '../flows/actions'
import { isLimit } from '../flows/fields'

export type SavedList = {
  css: string
  skip?: number
  limit: number | null
  cells: { css: string; many: boolean; required?: boolean }[]
}

type PageRequest = {
  id?: string | null
  fresh?: boolean
  url: string
  actions?: PageAction[]
  saved?: string[]
  lists?: SavedList[]
}

const isSavedList = (list: SavedList | null) =>
  typeof list?.css === 'string' &&
  (list.skip === undefined || isLimit(list.skip)) &&
  (list.limit === null || isLimit(list.limit)) &&
  Array.isArray(list.cells) &&
  list.cells.every(
    (cell) =>
      typeof cell?.css === 'string' &&
      typeof cell.many === 'boolean' &&
      ['undefined', 'boolean'].includes(typeof cell.required),
  )

export const validatePage = validator('json', (body: PageRequest, c) => {
  const url = typeof body?.url === 'string' ? URL.parse(body.url) : null
  if (!url || !['http:', 'https:'].includes(url.protocol))
    return c.json({ error: 'http:// か https:// で始まる URL を入れてください' }, 400)
  const actions = readActions(body.actions ?? [])
  if (!actions) return c.json({ error: '操作の内容が正しくありません' }, 400)
  const saved = body.saved ?? []
  if (!Array.isArray(saved) || !saved.every((css) => typeof css === 'string'))
    return c.json({ error: '値の場所の形が正しくありません' }, 400)
  const lists = body.lists ?? []
  if (!Array.isArray(lists) || !lists.every(isSavedList))
    return c.json({ error: '一覧の場所の形が正しくありません' }, 400)
  const id = typeof body.id === 'string' ? body.id : null
  return { id, fresh: body.fresh === true, url: url.href, actions, saved, lists }
})
