import { useEffect, useRef } from 'hono/jsx/dom'
import type { PageControl, PageText, PageView } from '../../shared/types'
import {
  actionsChanged,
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

function guide({ cropped, settled }: PageView): string {
  if (openingPage.value) return '最初から操作し直しています'
  if (actionsChanged()) return '操作を変える前の写真です。「開き直して確かめる」を押してください'
  const target = repicking.value === null ? undefined : picks.value[repicking.value]
  const photo = [
    settled ? '' : '。通信が終わる前の写真なので、内容が古いかもしれません',
    cropped ? '。長いページなので、上の部分だけを写しています' : '',
  ].join('')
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
        actionsChanged() ||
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
      disabled={openingPage.value || actionsChanged()}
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
      <p role="status">{guide(page)}</p>
      {filling.value && <FillControl key={filling.value.css} control={filling.value} />}
      <div
        class="window"
        aria-busy={String(openingPage.value)}
        data-outdated={String(actionsChanged())}
      >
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
