import type { ElementHandle, Frame, Locator, Page } from 'playwright'

const coveredMark = 'data-browser-flow-covered'

function shownStrings(elements: Element[], mark: string): string[] {
  return elements.map((element) => {
    element.removeAttribute(mark)
    const { value, placeholder } = element as HTMLInputElement
    const ownText = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join('')
    return [ownText, value, placeholder].filter((text) => typeof text === 'string').join('\n')
  })
}

async function markFrame(frame: Frame, mask: (text: string) => string) {
  const elements = await frame.evaluateHandle(() => [...document.querySelectorAll('*')])
  // 伏せる文字をページに渡して探させない: 移動先のページのスクリプトに読まれる
  const strings = await elements.evaluate(shownStrings, coveredMark)
  const found = strings.flatMap((text, index) => (mask(text) === text ? [] : [index]))
  await elements.evaluate(
    (all, { found, mark }) => found.forEach((index) => all[index]!.setAttribute(mark, '')),
    { found, mark: coveredMark },
  )
}

export async function coverSecrets(
  page: Page,
  mask: (text: string) => string,
  filled: ElementHandle[],
): Promise<Locator[]> {
  if (!filled.length) return []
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
