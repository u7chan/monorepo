import type { Locator, Page } from 'playwright'
import { parse } from 'yaml'
import { describeAction } from '../../shared/describe'
import type { PageAction, Target } from '../../shared/types'
import { BrowserError, explain, locate } from '../browser'

export class OperationError extends BrowserError {}

export const pickedPlace = 'css:light='

const maxNameLength = 40

async function roleTarget(place: Locator): Promise<Target[]> {
  const [node] = parse(await place.ariaSnapshot()) as (string | Record<string, unknown>)[]
  const title = typeof node === 'string' ? node : Object.keys(node ?? {})[0]
  const [, role, name] = title?.match(/^(\w+) ("(?:[^"\\]|\\.)*")/) ?? []
  return role && name ? [{ by: 'role', role, name: JSON.parse(name) }] : []
}

async function readableTarget(page: Page, target: Target): Promise<Target> {
  if (target.by !== 'css' || !target.css.startsWith(pickedPlace)) return target
  const place = locate(page, target)
  const element = await place.elementHandle()
  const text = (await place.innerText()).trim()
  const candidates: Target[] = [...(await roleTarget(place)), { by: 'text', text }]
  for (const candidate of candidates) {
    const name = candidate.by === 'role' ? candidate.name : text
    // 長い名前は使わない: 商品名や価格などの中身を含み、次に開いたときに変わりやすい
    if (!name || name.length > maxNameLength) continue
    const found = locate(page, candidate)
    if ((await found.count()) !== 1) continue
    const isSame = await found.evaluate(
      (node, { chosen, by }) =>
        by === 'role'
          ? node === chosen || node === (chosen as HTMLLabelElement).control
          : chosen!.contains(node),
      { chosen: element, by: candidate.by },
    )
    if (isSame) return candidate
  }
  return target
}

export async function operate(page: Page, action: PageAction): Promise<PageAction> {
  let readable = action
  try {
    readable = { ...action, target: await readableTarget(page, action.target) }
    const place = locate(page, readable.target)
    if (readable.kind === 'click') await place.click()
    else await place.fill(readable.text)
    return readable
  } catch (error) {
    throw new OperationError(`${describeAction(readable)}操作で止まりました（${explain(error)}）`)
  }
}
