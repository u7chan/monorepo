import type { ElementHandle, Frame, Locator, Page } from 'playwright'

const coveredMark = 'data-browser-flow-covered'

export type Entered = {
  mask: (text: string) => string
  filled: ElementHandle[]
  isResumed: boolean
}

type Shown = {
  parents: number[]
  fields: string[]
  texts: { parent: number; text: string }[]
}

function readShown(elements: Element[], mark: string): Shown {
  const indexes = new Map(elements.map((element, index) => [element, index]))
  const indexOf = (element: Element | null) => (element && indexes.get(element)) ?? -1
  for (const element of elements) element.removeAttribute(mark)
  const texts: Shown['texts'] = []
  const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const { parentElement, textContent } = walker.currentNode
    texts.push({ parent: indexOf(parentElement), text: textContent ?? '' })
  }
  return {
    parents: elements.map((element) => indexOf(element.parentElement)),
    fields: elements.map((element) => {
      const { value, placeholder } = element as HTMLInputElement
      return [value, placeholder].filter((text) => typeof text === 'string').join('\n')
    }),
    texts,
  }
}

function findSecrets({ parents, fields, texts }: Shown, mask: (text: string) => string): number[] {
  const hasSecret = (text: string) => mask(text) !== text
  const ranges = parents.map(() => ({ start: texts.length, end: 0 }))
  texts.forEach(({ parent }, at) => {
    for (let index = parent; index >= 0; index = parents[index]!) {
      const range = ranges[index]!
      range.start = Math.min(range.start, at)
      range.end = at + 1
    }
  })
  const left = texts.map(({ text }) => text)
  const isShownIn = (index: number) => {
    const { start, end } = ranges[index]!
    const parts = left.slice(start, end)
    // そのままつなぐだけにしない: 分けた要素の間の改行や字下げは、画面では見えないことがある
    return hasSecret(parts.join('')) || hasSecret(parts.map((part) => part.trim()).join(''))
  }
  const candidates = new Set<number>()
  parents.forEach((parent, index) => {
    if ((parent < 0 || candidates.has(parent)) && isShownIn(index)) candidates.add(index)
  })
  // 内側から調べ、見つけた分は消す: 外側まで覆うと、関係のない部分も写らなくなる
  const smallest = [...candidates].reverse().filter((index) => {
    if (!isShownIn(index)) return false
    const { start, end } = ranges[index]!
    left.fill('\0', start, end)
    return true
  })
  return [...smallest, ...fields.flatMap((text, index) => (hasSecret(text) ? [index] : []))]
}

async function markFrame(frame: Frame, mask: (text: string) => string) {
  const elements = await frame.evaluateHandle(() => [...document.querySelectorAll('*')])
  // 伏せる文字をページに渡して探させない: 移動先のページのスクリプトに読まれる
  const found = findSecrets(await elements.evaluate(readShown, coveredMark), mask)
  await elements.evaluate(
    (all, { found, mark }) => found.forEach((index) => all[index]!.setAttribute(mark, '')),
    { found, mark: coveredMark },
  )
}

export async function coverSecrets(
  page: Page,
  { mask, filled, isResumed }: Entered,
): Promise<Locator[]> {
  if (!filled.length && !isResumed) return []
  const frames = page.frames()
  await Promise.all(
    frames.map((frame) =>
      markFrame(frame, mask).catch((error) => {
        // 埋め込みの失敗では止めない: 広告などの枠は、調べている間に消えることがある
        if (frame === page.mainFrame()) throw error
      }),
    ),
  )
  for (const field of filled)
    await field
      .evaluate((element, mark) => (element as Element).setAttribute(mark, ''), coveredMark)
      // ページが移ると、前のページの欄は調べられない
      .catch(() => {})
  return frames.map((frame) => frame.locator(`[${coveredMark}]`))
}
