import { computed, signal } from 'hono/jsx/signal'

const storageKey = 'browser-flow:steps-width'
const minWidth = 300
const maxShare = 0.6

const viewportWidth = signal(innerWidth)
const chosenWidth = signal(Number(localStorage.getItem(storageKey)) || null)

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
  if (chosenWidth.value) localStorage.setItem(storageKey, String(chosenWidth.value))
}

export function resetStepsWidth() {
  chosenWidth.value = null
  localStorage.removeItem(storageKey)
}
