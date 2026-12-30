import { expect, it } from 'bun:test'

it('保存領域を使えないブラウザーでも、幅を変えて元に戻せる', async () => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get: () => {
      throw new DOMException('denied', 'SecurityError')
    },
  })
  Object.assign(globalThis, { innerWidth: 1000, addEventListener: () => {} })
  const { keepStepsWidth, resetStepsWidth, setStepsWidth, stepsWidth } =
    await import('../../src/client/editor/steps-width')
  expect(stepsWidth.value).toBe(300)
  setStepsWidth(450)
  keepStepsWidth()
  expect(stepsWidth.value).toBe(450)
  resetStepsWidth()
  expect(stepsWidth.value).toBe(300)
})
