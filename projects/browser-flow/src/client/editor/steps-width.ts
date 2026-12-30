import { computed, signal } from 'hono/jsx/signal'

const storageKey = 'browser-flow:steps-width'
const minWidth = 300
const maxShare = 0.6

// 例外をそのまま投げない: 保存領域を拒否するブラウザーで、読み込みに失敗してアプリ全体が開かなくなる
function tryStorage<T>(use: (storage: Storage) => T): T | null {
  try {
    return use(localStorage)
  } catch {
    return null
  }
}

const viewportWidth = signal(innerWidth)
const chosenWidth = signal(Number(tryStorage((storage) => storage.getItem(storageKey))) || null)

addEventListener('resize', () => {
  viewportWidth.value = innerWidth
})

export const widthLimits = computed(() => ({
  min: minWidth,
  max: Math.max(minWidth, Math.round(viewportWidth.value * maxShare)),
}))

const fit = (width: number) =>
  Math.round(Math.max(widthLimits.value.min, Math.min(width, widthLimits.value.max)))

export const stepsWidth = computed(() =>
  fit(chosenWidth.value ?? Math.min(viewportWidth.value * 0.3, 400)),
)

export function setStepsWidth(width: number) {
  chosenWidth.value = fit(width)
}

export function keepStepsWidth() {
  const width = chosenWidth.value
  if (width) tryStorage((storage) => storage.setItem(storageKey, String(width)))
}

export function resetStepsWidth() {
  chosenWidth.value = null
  tryStorage((storage) => storage.removeItem(storageKey))
}
