import {
  keepStepsWidth,
  resetStepsWidth,
  setStepsWidth,
  stepsWidth,
  widthLimits,
} from './steps-width'
import './width-handle.css'

const keyStep = 16

function startResize(event: PointerEvent) {
  const handle = event.currentTarget as HTMLElement
  if (event.button !== 0 || 'dragging' in handle.dataset) return
  const { pointerId } = event
  const offset = stepsWidth.value - event.clientX
  const listening = new AbortController()
  const { signal } = listening
  handle.setPointerCapture(pointerId)
  handle.dataset.dragging = ''
  handle.addEventListener(
    'pointermove',
    ({ clientX, pointerId: moved }) => {
      if (moved !== pointerId) return
      if (clientX + offset !== stepsWidth.value) setStepsWidth(clientX + offset)
    },
    { signal },
  )
  handle.addEventListener(
    'lostpointercapture',
    ({ pointerId: lost }) => {
      if (lost !== pointerId) return
      listening.abort()
      delete handle.dataset.dragging
      keepStepsWidth()
    },
    { signal },
  )
}

function resizeByKey(event: KeyboardEvent) {
  const { min, max } = widthLimits.value
  const width = {
    ArrowLeft: stepsWidth.value - keyStep,
    ArrowRight: stepsWidth.value + keyStep,
    Home: min,
    End: max,
  }[event.key]
  if (width === undefined) return
  event.preventDefault()
  setStepsWidth(width)
  keepStepsWidth()
}

export function WidthHandle() {
  return (
    <div
      class="width-handle"
      role="separator"
      tabindex={0}
      aria-label="手順の幅"
      aria-orientation="vertical"
      aria-valuenow={stepsWidth.value}
      aria-valuemin={widthLimits.value.min}
      aria-valuemax={widthLimits.value.max}
      title="ドラッグで幅を変更、ダブルクリックで元に戻す"
      onPointerDown={startResize}
      onKeyDown={resizeByKey}
      onDblClick={resetStepsWidth}
    />
  )
}
