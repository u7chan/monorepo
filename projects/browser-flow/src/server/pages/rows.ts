import { errors, type Page } from 'playwright'
import { imageName } from '../../shared/image-name'
import { BrowserError } from '../browser'

export type Taken = { content: string; source: string; inner: string; image: string | null }

export const valueOf = ({ content, image }: Pick<Taken, 'content' | 'image'>): string =>
  image === null ? content.trim() : imageName(image)

export type RowPlace = {
  css: string
  limit: number | null
  cells: { name: string | null; css: string; many: boolean }[]
}

function readRows(
  rows: Element[],
  { limit, cells }: { limit: number | null; cells: string[] },
): Taken[][][] {
  return rows.slice(0, limit ?? rows.length).map((row) =>
    cells.map((css) => {
      // querySelectorAll だけに任せない: :scope を渡しても、行そのものは返らない
      const found = css === ':scope' ? [row] : [...row.querySelectorAll(css)]
      return found.map((element) => ({
        content: (element as HTMLElement).innerText ?? element.textContent ?? '',
        source: element.outerHTML,
        inner: element.textContent ?? '',
        image: element instanceof HTMLImageElement ? element.currentSrc || element.src : null,
      }))
    }),
  )
}

export async function takeRows(
  page: Page,
  name: string,
  { css, limit, cells }: RowPlace,
  timeoutMs?: number,
): Promise<(Taken | null | Taken[])[][]> {
  const place = page.locator(css)
  try {
    await place.first().waitFor({ state: 'attached', timeout: timeoutMs })
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error
    throw new BrowserError(`「${name}」の行が見つかりません`)
  }
  const rows = await place.evaluateAll(readRows, { limit, cells: cells.map((cell) => cell.css) })
  if (!rows.length) throw new BrowserError(`「${name}」の行が見つかりません`)
  cells.forEach((cell, at) => {
    const label = cell.name === null ? `「${name}」の値` : `「${name}」の「${cell.name}」`
    if (!cell.many && rows.some((row) => row[at]!.length > 1))
      throw new BrowserError(`${label}に合う要素が、1 つの行に複数あります`)
    if (rows.every((row) => !row[at]!.length))
      throw new BrowserError(`${label}が、どの行にも見つかりません`)
  })
  return rows.map((row) => row.map((found, at) => (cells[at]!.many ? found : (found[0] ?? null))))
}
