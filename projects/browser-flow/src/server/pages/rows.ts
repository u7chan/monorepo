import { errors, type Page } from 'playwright'
import { imageName } from '../../shared/image-name'
import { BrowserError } from '../browser'

export type Taken = { content: string; source: string; inner: string; image: string | null }

export const valueOf = ({ content, image }: Pick<Taken, 'content' | 'image'>): string =>
  image === null ? content.trim() : imageName(image)

export type RowPlace = {
  css: string
  skip?: number
  limit: number | null
  cells: { name: string | null; css: string; many: boolean; required?: boolean }[]
}

function readRows(
  rows: Element[],
  {
    skip,
    limit,
    cells,
  }: { skip: number; limit: number | null; cells: { css: string; required?: boolean }[] },
): { rows: Taken[][][]; dropped: number } {
  const rest = rows.slice(skip)
  const required = cells.flatMap((cell) => (cell.required ? [cell.css] : []))
  // 値が空かどうかで決めない: 中身が空なだけの行まで消えてしまう
  const kept = rest.filter((row) =>
    required.every((css) => css === ':scope' || row.querySelector(css)),
  )
  // 読んでから絞らない: 長い一覧では、使わない行の HTML まで溜め込んでしまう
  const read = kept.slice(0, limit ?? kept.length).map((row) =>
    cells.map(({ css }) => {
      // querySelectorAll だけに任せない: :scope を渡しても、行そのものは返らない
      const elements = css === ':scope' ? [row] : [...row.querySelectorAll(css)]
      return elements.map((element) => ({
        content: (element as HTMLElement).innerText ?? element.textContent ?? '',
        source: element.outerHTML,
        inner: element.textContent ?? '',
        image: element instanceof HTMLImageElement ? element.currentSrc || element.src : null,
      }))
    }),
  )
  return { rows: read, dropped: rest.length - kept.length }
}

export async function takeRows(
  page: Page,
  name: string,
  { css, skip = 0, limit, cells }: RowPlace,
  timeoutMs?: number,
): Promise<{ rows: (Taken | null | Taken[])[][]; dropped: number }> {
  const place = page.locator(css)
  try {
    await place.first().waitFor({ state: 'attached', timeout: timeoutMs })
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error
    throw new BrowserError(`「${name}」の行が見つかりません`)
  }
  const { rows, dropped } = await place.evaluateAll(readRows, {
    skip,
    limit,
    cells: cells.map(({ css, required }) => ({ css, required })),
  })
  if (!rows.length)
    throw new BrowserError(
      skip || dropped
        ? `「${name}」は、指定した行を飛ばすと、1 件も残りません`
        : `「${name}」の行が見つかりません`,
    )
  cells.forEach((cell, at) => {
    const label = cell.name === null ? `「${name}」の値` : `「${name}」の「${cell.name}」`
    if (!cell.many && rows.some((row) => row[at]!.length > 1))
      throw new BrowserError(`${label}に合う要素が、1 つの行に複数あります`)
    if (rows.every((row) => !row[at]!.length))
      throw new BrowserError(`${label}が、どの行にも見つかりません`)
  })
  return {
    rows: rows.map((row) => row.map((found, at) => (cells[at]!.many ? found : (found[0] ?? null)))),
    dropped,
  }
}
