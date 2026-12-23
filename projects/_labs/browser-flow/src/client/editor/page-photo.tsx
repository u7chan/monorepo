import { useEffect, useRef } from 'hono/jsx/dom'
import type { PageView } from '../../shared/types'
import { picks, pickText, repicking } from './editor-store'
import './page-photo.css'

export function PagePhoto({ page }: { page: PageView }) {
  const across = (value: number) => `${(value / page.width) * 100}%`
  const down = (value: number) => `${(value / page.height) * 100}%`
  const target = repicking.value === null ? undefined : picks.value[repicking.value]
  const photo = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (target) photo.current?.scrollIntoView({ block: 'nearest' })
  }, [repicking.value])
  return (
    <div class="page-photo" ref={photo}>
      <p role="status">
        {target
          ? `「${target.name}」の新しい場所をタップしてください`
          : '欲しい値をタップしてください。もう一度タップすると外れます'}
        {page.cropped && '。長いページなので、上の部分だけを写しています'}
      </p>
      <div class="window">
        <div class="photo">
          <img src={`data:image/jpeg;base64,${page.image}`} alt="" />
          {page.texts.map((source, index) => (
            <button
              key={index}
              type="button"
              disabled={
                target !== undefined &&
                picks.value.some((pick) => pick !== target && pick.css === source.css)
              }
              aria-label={source.text}
              aria-pressed={String(picks.value.some((pick) => pick.css === source.css))}
              style={{
                left: across(source.x),
                top: down(source.y),
                width: across(source.width),
                height: down(source.height),
              }}
              onClick={() => pickText(source)}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
