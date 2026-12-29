import { signal } from 'hono/jsx/signal'
import type { Box, PageGroup, PageShot } from '../../shared/types'
import { checking } from './check-store'
import { chooseRange } from './picks-store'
import { centerOf, suggestedSpots } from './list-range'
import './range-layer.css'

type Place = (box: Box) => Record<string, string>

const pointed = signal<string | null>(null)

export function RangeSpots({ shot, place }: { shot: PageShot; place: Place }) {
  const choose = (group: PageGroup, row: Box) => (event: MouseEvent) => {
    const { left, top, width, height } = (
      event.currentTarget as HTMLElement
    ).getBoundingClientRect()
    pointed.value = null
    // キーボードで押すと、座標は 0 になる
    const point = event.detail
      ? {
          x: row.x + ((event.clientX - left) / width) * row.width,
          y: row.y + ((event.clientY - top) / height) * row.height,
        }
      : centerOf(row)
    chooseRange(group.css, point)
  }
  const leave = () => {
    pointed.value = null
  }
  return (
    <div class="range-spots">
      {suggestedSpots(shot.groups, shot.texts).map(({ group, row, at }) => {
        const enter = () => {
          pointed.value = group.css
        }
        return (
          <button
            key={`${group.css} ${row.index}`}
            type="button"
            disabled={checking.value}
            aria-label={`${group.rows.length} 件の並びの ${at + 1} 件目`}
            data-pointed={String(pointed.value === group.css)}
            style={place(row)}
            onMouseEnter={enter}
            onMouseLeave={leave}
            onFocus={enter}
            onBlur={leave}
            onClick={choose(group, row)}
          />
        )
      })}
    </div>
  )
}

export function RangeFrames({ shot, rows, place }: { shot: PageShot; rows: Box[]; place: Place }) {
  const { width, height } = shot
  const holes = rows.map((row) => `M${row.x} ${row.y}h${row.width}v${row.height}h${-row.width}z`)
  return (
    <div class="range-frames">
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
        <path fill-rule="evenodd" d={`M0 0h${width}v${height}h${-width}z${holes.join('')}`} />
      </svg>
      {rows.map((row, at) => (
        <span key={at} style={place(row)} />
      ))}
    </div>
  )
}
