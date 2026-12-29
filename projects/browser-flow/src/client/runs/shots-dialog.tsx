import { pathOf } from '../../shared/fields'
import { useEffect, useRef } from 'hono/jsx/dom'
import { Button } from '../ui/button'
import { Choices } from '../ui/choices'
import { ShotImage } from './shot-image'
import './shots-dialog.css'
import { closeShots, isNaming, moveShot, showShot, viewing, type Frame } from './shots-store'

function Stepper({ frames, index }: { frames: Frame[]; index: number }) {
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    list.current
      ?.querySelector('[aria-current]')
      ?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [index])
  return (
    <ol class="stepper" ref={list}>
      {frames.map(({ title, label, step, source }, at) => (
        <li key={source} data-passed={String(at <= index)} data-failed={String(step === null)}>
          <button
            type="button"
            aria-label={`${title}: ${label}`}
            aria-current={at === index ? 'step' : undefined}
            onClick={() => showShot(at)}
          >
            <span>{step === null ? '✕' : step + 1}</span>
          </button>
        </li>
      ))}
    </ol>
  )
}

function KeyBar({ hiddenKeys }: { hiddenKeys: string[][] }) {
  return (
    <div class="keys">
      <Choices
        label="写真の印"
        choices={[
          {
            label: '印だけ',
            isChosen: !isNaming.value,
            choose: () => (isNaming.value = false),
          },
          { label: 'キー名', isChosen: isNaming.value, choose: () => (isNaming.value = true) },
        ]}
      />
      {hiddenKeys.length > 0 && (
        <div class="hidden-keys">
          写真に写っていないキー:
          {hiddenKeys.map((key) => (
            <code key={pathOf(key)}>{pathOf(key)}</code>
          ))}
        </div>
      )}
    </div>
  )
}

function Viewer({ frames, index }: { frames: Frame[]; index: number }) {
  const frame = frames[index]!
  const hiddenKeys = frame.shot?.hiddenKeys
  return (
    <>
      <Stepper frames={frames} index={index} />
      <p id="shots-title" aria-live="polite">
        <span key={frame.source}>{frame.label}</span>
      </p>
      <div class="screens">
        <div class="track" style={{ transform: `translateX(${index * -100}%)` }}>
          {frames.map((item) => (
            <ShotImage
              key={item.source}
              frame={item}
              isLazy={false}
              isNaming={isNaming.value && item.shot?.hiddenKeys !== undefined}
            />
          ))}
        </div>
      </div>
      {hiddenKeys && <KeyBar hiddenKeys={hiddenKeys} />}
    </>
  )
}

export function ShotsDialog() {
  const dialog = useRef<HTMLDialogElement>(null)
  const shown = viewing.value
  const isOpen = shown !== null
  useEffect(() => {
    if (!isOpen) {
      dialog.current?.close()
      return
    }
    dialog.current?.showModal()
    dialog.current?.querySelector<HTMLElement>('[aria-current]')?.focus()
    const move = ({ key }: KeyboardEvent) => {
      if (key === 'ArrowLeft') moveShot(-1)
      if (key === 'ArrowRight') moveShot(1)
    }
    // dialog では受け取らない: 端まで進んでボタンが無効になると、キーの入力が dialog に届かない
    document.addEventListener('keydown', move)
    return () => document.removeEventListener('keydown', move)
  }, [isOpen])
  return (
    <dialog ref={dialog} class="shots-dialog" aria-labelledby="shots-title" onClose={closeShots}>
      {shown && <Viewer frames={shown.frames} index={shown.index} />}
      <div class="buttons">
        <Button look="outline" disabled={!shown?.index} onClick={() => moveShot(-1)}>
          前へ
        </Button>
        <Button
          look="outline"
          disabled={!shown?.frames[shown.index + 1]}
          onClick={() => moveShot(1)}
        >
          次へ
        </Button>
        <Button look="quiet" onClick={() => dialog.current?.close()}>
          閉じる
        </Button>
      </div>
    </dialog>
  )
}
