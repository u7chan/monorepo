import type { Page } from 'playwright'
import type { PageField, PageFlow, PageList, StepDetail, Value, Values } from '../../shared/types'
import { takeRows, valueOf, type Taken } from '../pages/rows'

const maxLoggedRows = 3

// {} にしない: __proto__ という名前のとき、共通の原型に値を書き込んでしまう
export const emptyValues = <T>(): Record<string, T> => Object.create(null)

type Reading = {
  page: Page
  mask: (text: string) => string
  detail: (detail: StepDetail) => void
}

function groupIn(values: Values, name: string): Values {
  const group = values[name]
  if (typeof group === 'object' && !Array.isArray(group)) return group
  return (values[name] = emptyValues<Value>())
}

async function extractValue(reading: Reading, { name, css }: PageField) {
  const { page, detail } = reading
  detail(`「${name}」を探す場所: ${css}`)
  // 文字と HTML を別々に読まない: 間にページが書き換わると、ログが値の根拠にならない
  const taken = await page.locator(css).evaluate((element) => ({
    content: (element as HTMLElement).innerText ?? element.textContent ?? '',
    source: element.outerHTML,
    inner: element.textContent ?? '',
    image: element instanceof HTMLImageElement ? element.currentSrc || element.src : null,
  }))
  return readValue(reading, taken, { key: name })
}

async function extractList(reading: Reading, { name, css }: PageField, list: PageList) {
  const { page, detail } = reading
  detail(`「${name}」の行を探す場所: ${css}`)
  const cells = list.cells.map((cell) => ({
    name: list.plain ? null : cell.name,
    css: cell.css,
    many: cell.many ?? false,
    required: cell.required,
  }))
  const { rows, dropped } = await takeRows(page, name, {
    css,
    skip: list.skip,
    limit: list.limit,
    cells,
  })
  if (list.skip) detail(`先頭の ${list.skip} 行を飛ばします`)
  if (dropped) {
    const names = list.cells
      .filter(({ required }) => required)
      .map((cell) => `「${cell.name || name}」`)
    detail(`${names.join('')}がない ${dropped} 行を飛ばします`)
  }
  detail(`${rows.length} 行を取得します`)
  const values = rows.map((row, index) =>
    row.map((taken, at) => {
      const place =
        index < maxLoggedRows ? { key: cells[at]!.name ?? name, row: index + 1 } : undefined
      if (place && (!taken || (Array.isArray(taken) && !taken.length)))
        detail({ ...place, source: null })
      if (!taken) return null
      const read = (item: Taken) => readValue(reading, item, place)
      return Array.isArray(taken) ? taken.map(read) : read(taken)
    }),
  )
  if (rows.length > maxLoggedRows)
    detail(`${maxLoggedRows + 1} 行目からは、HTML をログに残しません`)
  if (list.plain) return values.map(([value]) => value ?? null)
  return values.map((row) =>
    Object.fromEntries(list.cells.map((cell, at) => [cell.name, row[at] ?? null])),
  )
}

function readValue(
  { mask, detail }: Reading,
  taken: Taken,
  place?: { key: string; row?: number },
): string {
  const { content, source, inner } = taken
  const value = valueOf(taken)
  if (!place) return value
  const isSecret = [value, content, inner].some((text) => mask(text) !== text)
  // HTML の中の一致だけを伏せて済ませない: タグで分かれた値は一致せず、そのまま残る
  // HTML だけで済ませない: picture などで選ばれた画像の名前は、img の HTML に出ないことがある
  const image = !isSecret && taken.image !== null && value ? { image: value } : {}
  detail({ ...place, source: isSecret ? '***' : source, ...image })
  return value
}

export async function takeFields(
  reading: Reading,
  { fields, group }: Pick<PageFlow, 'fields' | 'group'>,
  values: Values,
) {
  const taken = group === undefined ? values : groupIn(values, group)
  for (const field of fields)
    taken[field.name] = field.list
      ? await extractList(reading, field, field.list)
      : await extractValue(reading, field)
}
