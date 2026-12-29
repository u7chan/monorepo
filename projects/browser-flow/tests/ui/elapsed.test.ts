import { expect, it } from 'bun:test'
import { join } from 'node:path'
import { openBrowser, openPage } from '../../src/server/browser'

type TestWindow = {
  show: (since: number | null) => void
  paint: () => void
}

it('描画が止まっている間に実行が終わっても、前の経過時間を残さない', async () => {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, 'elapsed-page.tsx')],
    target: 'browser',
  })
  const script = await outputs.find(({ path }) => path.endsWith('.js'))!.text()
  const browser = await openBrowser()
  try {
    const page = await openPage(browser, 1500)
    await page.evaluate(() => {
      const waiting: FrameRequestCallback[] = []
      window.requestAnimationFrame = (callback) => waiting.push(callback)
      Object.assign(window, {
        paint: () => waiting.splice(0).forEach((callback) => callback(performance.now())),
      })
    })
    await page.addScriptTag({ content: script, type: 'module' })
    const show = (since: number | null) =>
      page.evaluate((value) => (window as unknown as TestWindow).show(value), since)
    await show(Date.now() - 60_000)
    await show(null)
    await page.evaluate(() => (window as unknown as TestWindow).paint())
    await page.waitForTimeout(2500)
    expect(await page.textContent('button')).toBe('実行')
    await show(Date.now())
    expect(await page.locator('.elapsed').count()).toBe(1)
  } finally {
    await browser.close()
  }
})
