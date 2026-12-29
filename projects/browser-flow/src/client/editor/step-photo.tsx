import { useEffect, useRef } from 'hono/jsx/dom'
import type { Box, PageControl, PageShot, PageText } from '../../shared/types'
import { Elapsed } from '../ui/elapsed'
import { Spinner } from '../ui/spinner'
import { CheckButton } from './check-button'
import {
  address,
  isTakingSelected,
  oldPhoto,
  isChosen,
  isListPick,
  picks,
  repicking,
  selected,
  shots,
  shownShot,
  shownTexts,
  steps,
  taking,
  type Step,
} from './steps-store'
import { checking, checkingSince, checkingText, liveShot } from './check-store'
import { chooseControl } from './step-edits-store'
import { pickText, framedRows } from './picks-store'
import { cellAt, isInList } from './picked-list'
import { stacked } from './list-range'
import { RangeFrames, RangeSpots } from './range-layer'
import './step-photo.css'
import { useCrossfade } from './use-crossfade'

const selectedStep = () => steps.value.find(({ id }) => id === selected.value)

function selectedNumber(): number {
  if (selected.value === 'open') return 1
  if (selected.value === 'take') return steps.value.length + 2
  return steps.value.findIndex(({ id }) => id === selected.value) + 2
}

function guide(step: Step | undefined): string {
  if (step?.kind === 'click')
    return step.target
      ? '押す直前の画面です。別の場所を押すように変えるときは、それを選んでください'
      : '押すものを選んでください'
  if (step?.kind === 'fill')
    return step.target
      ? '入力する直前の画面です。別の欄に変えるときは、それを選んでください'
      : '入力する欄を選んでください'
  if (step?.kind === 'goto')
    return 'URL を開く直前の画面です。確かめると、開いた画面が次の手順に出ます'
  if (selected.value === 'open') return '開いた直後の画面です'
  const target = repicking.value === null ? undefined : picks.value[repicking.value]
  if (target) return `「${target.name}」の新しい場所を選んでください`
  if (taking.value.kind === 'range')
    return '1 件分の枠を選んでください。同じ並びの残りも、まとめて選ばれます'
  return taking.value.kind === 'cells'
    ? '1 件の中で、欲しい文字や画像を選んでください。ほかの件でも同じ場所が選ばれます'
    : '欲しい文字や画像を選んでください。もう一度選ぶと外れます'
}

function warning({ cropped, settled }: PageShot): string {
  return [
    settled ? '' : '通信が終わる前の写真なので、内容が古いかもしれません。',
    cropped ? '長いページなので、上の部分だけを写しています。' : '',
  ].join('')
}

const isPickedAlone = (source: PageText) =>
  picks.value.some((pick) => !pick.list && pick.css === source.css)

const isListed = (source: PageText) =>
  picks.value.some((pick) => isListPick(pick) && cellAt(source, pick, shownTexts()) >= 0)

function isSelectable(source: PageText): boolean {
  if (taking.value.kind === 'cells') {
    const pick = picks.value[taking.value.pick]
    return !!pick && isListPick(pick) && isInList(source, pick, shownTexts())
  }
  if (isListed(source)) return false
  if (repicking.value === null) return true
  const target = picks.value[repicking.value]
  return !picks.value.some((pick) => pick !== target && !pick.list && pick.css === source.css)
}

function TextSpot({ source, place }: { source: PageText; place: Record<string, string> }) {
  return (
    <button
      type="button"
      disabled={checking.value || !isSelectable(source)}
      aria-label={source.text}
      aria-pressed={String(isPickedAlone(source) || isListed(source))}
      style={place}
      onClick={() => pickText(source)}
    />
  )
}

type ControlSpotProps = { control: PageControl; shot: PageShot; place: Record<string, string> }

function ControlSpot({ control, shot, place }: ControlSpotProps) {
  return (
    <button
      type="button"
      class="control"
      disabled={checking.value}
      aria-label={control.name || '名前のない要素'}
      aria-pressed={String(isChosen(control, shot))}
      style={place}
      onClick={() => {
        if (!isChosen(control, shot)) chooseControl(control)
      }}
    />
  )
}

function placeIn(shot: PageShot) {
  const across = (value: number) => `${(value / shot.width) * 100}%`
  const down = (value: number) => `${(value / shot.height) * 100}%`
  return ({ x, y, width, height }: Box) => ({
    left: across(x),
    top: down(y),
    width: across(width),
    height: down(height),
  })
}

function LivePhoto({ shot }: { shot: PageShot }) {
  const chosen = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: 'center' })
  }, [shot])
  return (
    <div class="window">
      <div class="photo live" style={{ maxWidth: `${shot.width}px` }}>
        <img src={`data:image/jpeg;base64,${shot.image}`} alt="" />
        {shot.chosen && <span class="chosen" ref={chosen} style={placeIn(shot)(shot.chosen)} />}
      </div>
    </div>
  )
}

function Photo({ shot, step }: { shot: PageShot; step: Step | undefined }) {
  const photo = useRef<HTMLDivElement>(null)
  useEffect(() => {
    photo.current
      ?.querySelector('[aria-pressed=true], .chosen')
      ?.scrollIntoView({ block: 'center' })
  }, [selected.value, shot.image])
  const place = placeIn(shot)
  const controls = step ? shot.controls.filter(({ kind }) => kind === step.kind) : []
  const isTaking = isTakingSelected()
  const frames = framedRows()
  return (
    <div class="window" aria-busy={String(checking.value)}>
      <div class="photo" ref={photo} style={{ maxWidth: `${shot.width}px` }}>
        <img src={`data:image/jpeg;base64,${shot.image}`} alt="" />
        {step && shot.chosen && !controls.some((control) => isChosen(control, shot)) && (
          <span class="chosen" style={place(shot.chosen)} />
        )}
        {controls.map((control, index) => (
          <ControlSpot key={`c${index}`} control={control} shot={shot} place={place(control)} />
        ))}
        {isTaking && frames.length > 0 && <RangeFrames shot={shot} rows={frames} place={place} />}
        {isTaking && taking.value.kind === 'range' && <RangeSpots shot={shot} place={place} />}
        {isTaking &&
          taking.value.kind !== 'range' &&
          stacked(shot.texts).map((source, index) => (
            <TextSpot key={`t${index}`} source={source} place={place(source)} />
          ))}
      </div>
    </div>
  )
}

function emptyMessage(): string {
  if (checking.value) return checkingText()
  if (!address.value.trim()) return '手順 1 にページの URL を入れてください'
  if (shownShot() === null) return 'ログイン済みの状態から確かめたので、この手順の画面はありません'
  if (selected.value === 'open') return '「プレビュー」を押すと、ここに画面が出ます'
  return shots.value.length
    ? '前の手順を変えたので、確かめ直すと、ここに今の画面が出ます'
    : 'ページを開いて確かめると、ここに画面が出ます'
}

function EmptyPhoto() {
  const shot = shownShot()
  const old = oldPhoto()
  const canCheck =
    !checking.value && (selected.value !== 'open' || shot === null) && address.value.trim()
  return (
    <div class="empty" data-old={String(!!old)}>
      {old && <img key={`${selected.value} ${old}`} class="old" src={old} alt="" />}
      <div class="message">
        {checking.value && <Spinner />}
        <p role="status">
          {emptyMessage()}
          {checking.value && <Elapsed since={checkingSince.value} />}
        </p>
        {canCheck && <CheckButton fresh={shot === null} />}
      </div>
    </div>
  )
}

export function StepPhoto() {
  const live = liveShot()
  const shot = live ?? shownShot()
  const step = selectedStep()
  const shown = live ? live.image : `${selected.value} ${shot ? shot.image : (oldPhoto() ?? '')}`
  const { current, leaving } = useCrossfade(shown)
  return (
    <section class="step-photo" aria-label="選んだ手順の画面">
      {shot && (
        <p role="status">
          {checking.value ? (
            <>
              <Spinner />
              {checkingText()}
              <Elapsed since={checkingSince.value} />
            </>
          ) : (
            <>
              <b>手順 {selectedNumber()} の画面</b> {guide(step)}
            </>
          )}
          {warning(shot) && <small>{warning(shot)}</small>}
        </p>
      )}
      <div class="stage">
        <div class="layer" ref={current}>
          {live ? (
            <LivePhoto key={shown} shot={live} />
          ) : shot ? (
            <Photo key={shown} shot={shot} step={step} />
          ) : (
            <EmptyPhoto key="empty" />
          )}
        </div>
        <div class="layer leaving" ref={leaving} aria-hidden="true" inert />
      </div>
    </section>
  )
}
