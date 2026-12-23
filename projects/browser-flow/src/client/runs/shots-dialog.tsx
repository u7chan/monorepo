import { useEffect, useRef } from 'hono/jsx/dom'
import { Button } from '../ui/button'
import { ShotImage } from './shot-image'
import './shots-dialog.css'
import { closeShots, moveShot, showShot, viewing, type Frame } from './shots-store'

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

function Viewer({ frames, index }: { frames: Frame[]; index: number }) {
  const frame = frames[index]!
  return (
    <>
      <Stepper frames={frames} index={index} />
      <p id="shots-title" aria-live="polite">
        <span key={frame.source}>{frame.label}</span>
      </p>
      <div class="screens">
        <div class="track" style={{ transform: `translateX(${index * -100}%)` }}>
          {frames.map((item) => (
            <ShotImage key={item.source} frame={item} isLazy={false} />
          ))}
        </div>
      </div>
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
