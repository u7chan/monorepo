import { labelsOf } from './key-labels'
import './shot-image.css'
import { ShotKeys } from './shot-keys'
import type { Frame } from './shots-store'

type ShotImageProps = { frame: Frame; isLazy?: boolean; isNaming?: boolean }

export function ShotImage({
  frame: { source, shot },
  isLazy = true,
  isNaming = false,
}: ShotImageProps) {
  const percent = (value: number, whole: number) => `${(value / whole) * 100}%`
  const named = new Set(labelsOf(shot?.marks ?? []).map(({ mark }) => mark))
  return (
    <span class="shot-image" data-naming={String(isNaming)}>
      <img src={source} alt="" loading={isLazy ? 'lazy' : 'eager'} />
      {shot?.marks.map((mark, index) => (
        <span
          key={index}
          class="mark"
          data-named={String(named.has(mark))}
          style={{
            left: percent(mark.x, shot.width),
            top: percent(mark.y, shot.height),
            width: percent(mark.width, shot.width),
            height: percent(mark.height, shot.height),
          }}
        />
      ))}
      {isNaming && shot && <ShotKeys shot={shot} />}
    </span>
  )
}
