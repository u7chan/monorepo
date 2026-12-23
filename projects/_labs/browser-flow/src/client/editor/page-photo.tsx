import { useEffect, useRef } from 'hono/jsx/dom'
import type { PageControl, PageText, PageView } from '../../shared/types'
import {
  filling,
  openingPage,
  operate,
  operating,
  picks,
  pickText,
  repicking,
  setOperating,
} from './editor-store'
import { FillControl } from './fill-control'
import './page-photo.css'

function guide(cropped: boolean): string {
  if (openingPage.value) return '最初から操作し直しています'
  const target = repicking.value === null ? undefined : picks.value[repicking.value]
  const photo = cropped ? '。長いページなので、上の部分だけを写しています' : ''
  if (operating.value)
    return `押すものか、入力欄をタップしてください。実際に操作し、開くたびに繰り返すので、購入や送信のボタンは選ばないでください${photo}`
  return target
    ? `「${target.name}」の新しい場所をタップしてください${photo}`
    : `欲しい値をタップしてください。もう一度タップすると外れます${photo}`
}

function TextSpot({ source, place }: { source: PageText; place: Record<string, string> }) {
  const target = repicking.value === null ? undefined : picks.value[repicking.value]
  return (
    <button
      type="button"
      disabled={
        openingPage.value ||
        (target !== undefined &&
          picks.value.some((pick) => pick !== target && pick.css === source.css))
      }
      aria-label={source.text}
      aria-pressed={String(picks.value.some((pick) => pick.css === source.css))}
      style={place}
      onClick={() => pickText(source)}
    />
  )
}

function ControlSpot({ control, place }: { control: PageControl; place: Record<string, string> }) {
  const isFill = control.kind === 'fill'
  return (
    <button
      type="button"
      class="control"
      disabled={openingPage.value}
      aria-label={`${control.name || '名前のない要素'}${isFill ? 'に入力する' : 'を押す'}`}
      aria-pressed={isFill ? String(filling.value === control) : undefined}
      style={place}
      onClick={() => {
        filling.value = isFill ? control : null
        if (!isFill) void operate(control)
      }}
    />
  )
}

export function PagePhoto({ page }: { page: PageView }) {
  const across = (value: number) => `${(value / page.width) * 100}%`
  const down = (value: number) => `${(value / page.height) * 100}%`
  const place = ({ x, y, width, height }: PageText | PageControl) => ({
    left: across(x),
    top: down(y),
    width: across(width),
    height: down(height),
  })
  const photo = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (repicking.value !== null) photo.current?.scrollIntoView({ block: 'nearest' })
  }, [repicking.value])
  return (
    <div class="page-photo" ref={photo}>
      <div class="mode" role="radiogroup" aria-label="写真をタップしたときの動き">
        {[false, true].map((value) => (
          <label key={String(value)}>
            <input
              type="radio"
              name="photo-mode"
              checked={operating.value === value}
              onChange={() => setOperating(value)}
            />
            {value ? '操作する' : '値を選ぶ'}
          </label>
        ))}
      </div>
      <p role="status">{guide(page.cropped)}</p>
      {filling.value && <FillControl key={filling.value.css} control={filling.value} />}
      <div class="window" aria-busy={String(openingPage.value)}>
        <div class="photo">
          <img src={`data:image/jpeg;base64,${page.image}`} alt="" />
          {operating.value
            ? page.controls.map((control, index) => (
                <ControlSpot key={`c${index}`} control={control} place={place(control)} />
              ))
            : page.texts.map((source, index) => (
                <TextSpot key={`t${index}`} source={source} place={place(source)} />
              ))}
        </div>
      </div>
    </div>
  )
}
