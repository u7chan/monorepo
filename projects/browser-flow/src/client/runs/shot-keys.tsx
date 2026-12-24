import { useEffect, useRef, useState } from 'hono/jsx/dom'
import type { Box, StepShot } from '../../shared/types'
import { labelsOf, placeLabels } from './key-labels'
import './shot-keys.css'

type Layout = { labels: Box[]; marks: Box[] }

function nearestIn(box: Box, near: Box) {
  const nearest = (start: number, length: number, at: number) => {
    const inset = Math.min(length / 2, 4)
    return Math.min(Math.max(at, start + inset), start + length - inset)
  }
  return {
    x: nearest(box.x, box.width, near.x + near.width / 2),
    y: nearest(box.y, box.height, near.y + near.height / 2),
  }
}

function Leader({ label, mark }: { label: Box; mark: Box }) {
  const end = nearestIn(mark, label)
  const start = nearestIn(label, { ...end, width: 0, height: 0 })
  const line = `M${start.x} ${start.y}L${end.x} ${end.y}`
  return (
    <>
      <path class="edge" d={line} />
      <path d={line} />
      <circle cx={end.x} cy={end.y} r="2.5" />
    </>
  )
}

export function ShotKeys({ shot }: { shot: StepShot }) {
  const layer = useRef<HTMLSpanElement>(null)
  const [layout, setLayout] = useState<Layout | null>(null)
  const labels = labelsOf(shot.marks)
  useEffect(() => {
    const element = layer.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      const area = { width: element.clientWidth, height: element.clientHeight }
      const scale = area.width / shot.width
      const toScreen = ({ x, y, width, height }: Box) => ({
        x: x * scale,
        y: y * scale,
        width: width * scale,
        height: height * scale,
      })
      const texts = [...element.querySelectorAll<HTMLElement>('.key')]
      const targets = labels.map(({ mark }, index) => ({
        mark: toScreen(mark),
        size: { width: texts[index]!.offsetWidth, height: texts[index]!.offsetHeight },
      }))
      setLayout({
        labels: placeLabels(targets, shot.marks.map(toScreen), area),
        marks: targets.map(({ mark }) => mark),
      })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [shot])
  return (
    <span class="shot-keys" ref={layer} data-placed={String(layout !== null)}>
      <svg aria-hidden="true">
        {layout?.labels.map((label, index) => (
          <Leader key={index} label={label} mark={layout.marks[index]!} />
        ))}
      </svg>
      {labels.map(({ text }, index) => (
        <span
          key={index}
          class="key"
          style={{
            left: `${layout?.labels[index]?.x ?? 0}px`,
            top: `${layout?.labels[index]?.y ?? 0}px`,
          }}
        >
          {text}
        </span>
      ))}
    </span>
  )
}
