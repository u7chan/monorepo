import type { PageView } from '../../shared/types'
import { picks, togglePick } from './editor-store'
import './page-photo.css'

export function PagePhoto({ page }: { page: PageView }) {
  const across = (value: number) => `${(value / page.width) * 100}%`
  const down = (value: number) => `${(value / page.height) * 100}%`
  return (
    <div class="page-photo">
      <p>
        欲しい値をタップしてください。もう一度タップすると外れます
        {page.cropped && '。長いページなので、上の部分だけを写しています'}
      </p>
      <div class="window">
        <div class="photo">
          <img src={`data:image/jpeg;base64,${page.image}`} alt="" />
          {page.texts.map((source, index) => (
            <button
              key={index}
              type="button"
              aria-label={source.text}
              aria-pressed={String(picks.value.some((pick) => pick.source === source))}
              style={{
                left: across(source.x),
                top: down(source.y),
                width: across(source.width),
                height: down(source.height),
              }}
              onClick={() => togglePick(source)}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
