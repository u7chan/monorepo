import type { Run } from '../../shared/types'
import './shot-button.css'
import { ShotImage } from './shot-image'
import { openShots, type Frame } from './shots-store'

export function ShotButton({ run, frame }: { run: Run; frame: Frame }) {
  return (
    <button
      type="button"
      class="shot-button"
      aria-label={`${frame.title}を拡大`}
      onClick={() => openShots(run, frame)}
    >
      <ShotImage frame={frame} />
    </button>
  )
}
