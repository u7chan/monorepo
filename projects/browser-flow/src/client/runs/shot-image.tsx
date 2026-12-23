import './shot-image.css'
import type { Frame } from './shots-store'

type ShotImageProps = { frame: Frame; isLazy?: boolean }

export function ShotImage({ frame: { source, shot }, isLazy = true }: ShotImageProps) {
  const percent = (value: number, whole: number) => `${(value / whole) * 100}%`
  return (
    <span class="shot-image">
      <img src={source} alt="" loading={isLazy ? 'lazy' : 'eager'} />
      {shot?.marks.map(({ x, y, width, height }, index) => (
        <span
          key={index}
          class="mark"
          style={{
            left: percent(x, shot.width),
            top: percent(y, shot.height),
            width: percent(width, shot.width),
            height: percent(height, shot.height),
          }}
        />
      ))}
    </span>
  )
}
