import type { ElementHandle, Locator, Page } from 'playwright'
import { parse } from 'yaml'
import { describeAction } from '../../shared/describe'
import type { PageAction, Target } from '../../shared/types'
import { BrowserError, explain, locate } from '../browser'

export class OperationError extends BrowserError {}

export const pickedPlace = 'css:light='

const maxNameLength = 40
const trialMs = 500

async function roleTarget(place: Locator): Promise<Target[]> {
  const nodes: (string | Record<string, unknown>)[] = parse(await place.ariaSnapshot()) ?? []
  const [node] = nodes
  const title = typeof node === 'string' ? node : Object.keys(node ?? {})[0]
  const [, role, name] = title?.match(/^(\w+) ("(?:[^"\\]|\\.)*")/) ?? []
  return role && name ? [{ by: 'role', role, name: JSON.parse(name) }] : []
}

function compareElements(found: Node, chosen: Node | null): 'same' | 'inside' | 'other' {
  if (found === chosen) return 'same'
  if (found === (chosen as HTMLLabelElement).control) return 'inside'
  if (!chosen!.contains(found)) return 'other'
  // 中にあるだけで同じとみなさない: カードの中のリンクなど、別の動きをするものを押してしまう
  const nearest = (found instanceof Element ? found : found.parentElement)?.closest(
    'a, button, input, select, textarea, summary, label, [role], [onclick]',
  )
  return !nearest || nearest.contains(chosen) ? 'inside' : 'other'
}

async function pointsTo(place: Locator, chosen: ElementHandle<Node> | null): Promise<boolean> {
  if ((await place.count()) !== 1) return false
  const relation = await place.evaluate(compareElements, chosen)
  if (relation !== 'inside') return relation === 'same'
  // 押せるかを確かめずに採用しない: 見た目を作り替えたチェックボックスは、本体が隠れている
  return place.click({ trial: true, timeout: trialMs }).then(
    () => true,
    () => false,
  )
}

async function readableTarget(page: Page, target: Target): Promise<Target> {
  if (target.by !== 'css' || !target.css.startsWith(pickedPlace)) return target
  const place = locate(page, target)
  const chosen = await place.elementHandle()
  const text = (await place.innerText()).trim()
  const candidates: Target[] = [...(await roleTarget(place)), { by: 'text', text }]
  for (const candidate of candidates) {
    const name = candidate.by === 'role' ? candidate.name : text
    // 長い名前は使わない: 商品名や価格などの中身を含み、次に開いたときに変わりやすい
    if (!name || name.length > maxNameLength) continue
    if (await pointsTo(locate(page, candidate), chosen)) return candidate
  }
  return target
}

async function fillText(place: Locator, text: string) {
  // 写真で選べなくするだけで済ませない: 要求を直接送れば、パスワード欄も指定できる
  const isPassword = await place.evaluate((element) => {
    // 指定された要素だけを見ない: ラベルを指定すると、Playwright はラベルが指す欄に入力する
    const field = element instanceof HTMLLabelElement ? element.control : element
    return field instanceof HTMLInputElement && field.type === 'password'
  })
  if (isPassword) throw new BrowserError('パスワード欄には入力できません')
  await place.fill(text)
}

export async function operate(page: Page, action: PageAction): Promise<PageAction> {
  let readable = action
  try {
    readable = { ...action, target: await readableTarget(page, action.target) }
    const place = locate(page, readable.target)
    if (readable.kind === 'click') await place.click()
    else await fillText(place, readable.text)
    return readable
  } catch (error) {
    throw new OperationError(`${describeAction(readable)}操作で止まりました（${explain(error)}）`)
  }
}
