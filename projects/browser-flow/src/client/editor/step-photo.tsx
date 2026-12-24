import { useEffect, useRef } from 'hono/jsx/dom'
import type { Box, PageControl, PageShot, PageText } from '../../shared/types'
import { Spinner } from '../ui/spinner'
import { CheckButton } from './check-button'
import {
  addingCell,
  address,
  checking,
  checkingText,
  chooseControl,
  isChosen,
  isListPick,
  pairing,
  picks,
  pickText,
  repicking,
  selected,
  shots,
  shownShot,
  steps,
  type Step,
} from './editor-store'
import { canPair, isInList, isTakenBy } from './picked-list'
import './step-photo.css'

const selectedStep = () => steps.value.find(({ id }) => id === selected.value)

function selectedNumber(): number {
  if (selected.value === 'open') return 1
  if (selected.value === 'take') return steps.value.length + 2
  return steps.value.findIndex(({ id }) => id === selected.value) + 2
}

function guide(step: Step | undefined): string {
  if (checking.value) return checkingText()
  if (step?.kind === 'click')
    return step.target
      ? '押す直前の画面です。別の場所を押すように変えるときは、それを選んでください'
      : '押すものを選んでください'
  if (step)
    return step.target
      ? '入力する直前の画面です。別の欄に変えるときは、それを選んでください'
      : '入力する欄を選んでください'
  if (selected.value === 'open') return '開いた直後の画面です'
  if (pairing.value)
    return pairing.value.first
      ? '別の行で、同じ位置にある文字を選んでください'
      : '一覧にしたい文字を、まず 1 つ選んでください'
  if (addingCell.value !== null)
    return '一覧の行の中から、加えたい文字を選んでください。もう一度選ぶと外れます'
  const target = repicking.value === null ? undefined : picks.value[repicking.value]
  return target
    ? `「${target.name}」の新しい場所を選んでください`
    : '欲しい文字を選んでください。もう一度選ぶと外れます'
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
  picks.value.some((pick) => isListPick(pick) && isTakenBy(source, pick))

function isPressed(source: PageText): boolean {
  if (pairing.value) return pairing.value.first?.css === source.css
  const pick = addingCell.value === null ? undefined : picks.value[addingCell.value]
  if (pick && isListPick(pick)) return isTakenBy(source, pick)
  return isPickedAlone(source) || isListed(source)
}

function isSelectable(source: PageText): boolean {
  if (pairing.value) {
    const { first } = pairing.value
    return first ? first.css === source.css || canPair(first, source) : source.rows.length > 0
  }
  if (addingCell.value !== null) return isInList(source, picks.value[addingCell.value]!.css)
  if (repicking.value !== null) {
    const target = picks.value[repicking.value]
    return !picks.value.some((pick) => pick !== target && !pick.list && pick.css === source.css)
  }
  return isPickedAlone(source) || !isListed(source)
}

function TextSpot({ source, place }: { source: PageText; place: Record<string, string> }) {
  return (
    <button
      type="button"
      disabled={checking.value || !isSelectable(source)}
      aria-label={source.text}
      aria-pressed={String(isPressed(source))}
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

function Photo({ shot, step }: { shot: PageShot; step: Step | undefined }) {
  const photo = useRef<HTMLDivElement>(null)
  useEffect(() => {
    photo.current
      ?.querySelector('[aria-pressed=true], .chosen')
      ?.scrollIntoView({ block: 'center' })
  }, [selected.value, shot.image])
  const across = (value: number) => `${(value / shot.width) * 100}%`
  const down = (value: number) => `${(value / shot.height) * 100}%`
  const place = ({ x, y, width, height }: Box) => ({
    left: across(x),
    top: down(y),
    width: across(width),
    height: down(height),
  })
  const controls = step ? shot.controls.filter(({ kind }) => kind === step.kind) : []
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
        {selected.value === 'take' &&
          shot.texts.map((source, index) => (
            <TextSpot key={`t${index}`} source={source} place={place(source)} />
          ))}
      </div>
    </div>
  )
}

function emptyMessage(): string {
  if (checking.value) return checkingText()
  if (!address.value.trim()) return '手順 1 にページの URL を入れてください'
  if (selected.value === 'open') return '「プレビュー」を押すと、ここに画面が出ます'
  return shots.value.length
    ? '前の手順を変えたので、画面が変わっているかもしれません'
    : 'ページを開いて確かめると、ここに画面が出ます'
}

export function StepPhoto() {
  const shot = shownShot()
  const step = selectedStep()
  return (
    <section class="step-photo" aria-label="選んだ手順の画面">
      {shot ? (
        <>
          <p role="status">
            <b>手順 {selectedNumber()} の画面</b> {checking.value && <Spinner />}
            {guide(step)}
            {warning(shot) && <small>{warning(shot)}</small>}
          </p>
          <Photo shot={shot} step={step} />
        </>
      ) : (
        <div class="empty">
          {checking.value && <Spinner />}
          <p role="status">{emptyMessage()}</p>
          {!checking.value && selected.value !== 'open' && address.value.trim() && <CheckButton />}
        </div>
      )}
    </section>
  )
}
