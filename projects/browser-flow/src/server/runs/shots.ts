import type { ElementHandle, Locator, Page } from 'playwright'
import type { ShotMark, StepShot } from '../../shared/types'
import { coverSecrets } from '../pages/cover'

export type TakenShot = StepShot & { image: Uint8Array }

type Cell = { key: string[]; css: string }

export type ShotPlace = {
  place: Locator
  key?: string[]
  rows?: { limit: number; cells: Cell[] }
}

type FoundPlace = { elements: ElementHandle<Node>[]; key?: string[]; cells: Cell[] }

type Secrecy = { mask: (text: string) => string; filled: ElementHandle[] }

const timeoutMs = 3000

function showElements(places: { elements: Node[]; key?: string[]; cells: Cell[] }[]): ShotMark[] {
  const boxOf = (element: Element) => element.getBoundingClientRect()
  const found = places.flatMap(({ elements, ...rest }) =>
    elements.flatMap((element) => (element instanceof Element ? [{ element, ...rest }] : [])),
  )
  // 先頭の要素を最後に動かす: 離れた要素が一度に収まらないとき、先頭のほうを写す
  for (const { element } of found.toReversed()) {
    const { x, y } = boxOf(element)
    element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    const moved = boxOf(element)
    if (moved.x !== x || moved.y !== y)
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  }
  const markOf = (element: Element, key?: string[]): ShotMark[] => {
    const { x, y, width, height, right, bottom } = boxOf(element)
    const isInside = x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight
    return isInside && width && height ? [{ x, y, width, height, ...(key && { key }) }] : []
  }
  return found.flatMap(({ element, key, cells }) => [
    ...markOf(element, key),
    ...cells.flatMap((cell) => {
      if (cell.css !== ':scope')
        return [...element.querySelectorAll(cell.css)].flatMap((item) => markOf(item, cell.key))
      // 項目名のない値には付けない: 行の印と、場所もキーも同じになる
      return cell.key.length > 1 ? markOf(element, cell.key) : []
    }),
  ])
}

function findElements(places: ShotPlace[]): Promise<FoundPlace[]> {
  return Promise.all(
    places.map(async ({ place, key, rows }) => {
      const elements = await place.elementHandles()
      if (rows) {
        // 行には値のキーを付けない: 値が写っていなくても、写ったことになる
        const isValueInside = rows.cells.some(
          (cell) => cell.key.length === 1 && cell.css !== ':scope',
        )
        return {
          elements: elements.slice(0, rows.limit),
          key: isValueInside ? undefined : key,
          cells: rows.cells,
        }
      }
      return { elements: elements.length === 1 ? elements : [], key, cells: [] }
    }),
  )
}

function findHiddenKeys(places: ShotPlace[], marks: ShotMark[]): string[][] {
  const shown = new Set(marks.map(({ key }) => JSON.stringify(key)))
  return places
    .flatMap(({ key, rows }) => rows?.cells.map((cell) => cell.key) ?? (key ? [key] : []))
    .filter((key) => !shown.has(JSON.stringify(key)))
}

export async function takeStepShot(
  page: Page,
  { mask, filled }: Secrecy,
  places: ShotPlace[],
): Promise<TakenShot> {
  const marks = await page.evaluate(showElements, await findElements(places))
  // ページ全体を撮らない: 長いページでは時間がかかり、撮るための変更が実行の結果に影響しうる
  const image = await page.screenshot({
    type: 'jpeg',
    quality: 75,
    timeout: timeoutMs,
    mask: await coverSecrets(page, mask, filled),
    maskColor: '#767676',
  })
  const hasKeys = places.some(({ key }) => key)
  return {
    ...page.viewportSize()!,
    marks,
    ...(hasKeys && { hiddenKeys: findHiddenKeys(places, marks) }),
    image,
  }
}
