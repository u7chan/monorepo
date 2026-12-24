import type { ElementHandle, Locator, Page } from 'playwright'
import type { Box, StepShot } from '../../shared/types'
import { coverSecrets } from '../pages/cover'

export type TakenShot = StepShot & { image: Uint8Array }

export type ShotPlace = { place: Locator; rows?: number }

type Secrecy = { mask: (text: string) => string; filled: ElementHandle[] }

const timeoutMs = 3000

function showElements(elements: Node[]): Box[] {
  const place = (element: Element) => element.getBoundingClientRect()
  const shown = elements.filter((element) => element instanceof Element)
  // 先頭の要素を最後に動かす: 離れた要素が一度に収まらないとき、先頭のほうを写す
  for (const element of shown.toReversed()) {
    const { x, y } = place(element)
    element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    const moved = place(element)
    if (moved.x !== x || moved.y !== y)
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  }
  return shown.flatMap((element) => {
    const { x, y, width, height, right, bottom } = place(element)
    const isInside = x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight
    return isInside && width && height ? [{ x, y, width, height }] : []
  })
}

async function findElements(places: ShotPlace[]) {
  const found = await Promise.all(
    places.map(async ({ place, rows }) => {
      const elements = await place.elementHandles()
      if (rows !== undefined) return elements.slice(0, rows)
      return elements.length === 1 ? elements : []
    }),
  )
  return found.flat()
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
  return { ...page.viewportSize()!, marks, image }
}
