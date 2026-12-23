import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { useInitialFocus } from '../ui/use-initial-focus'
import {
  address,
  changeAddress,
  check,
  preview,
  removeStep,
  rewriteStep,
  shots,
  stopped,
  type Step,
} from './editor-store'
import './step-settings.css'

const onSubmit = (action: () => Promise<void>) => (event: Event) => {
  event.preventDefault()
  void action()
}

export function OpenSettings() {
  const input = useInitialFocus(!address.value)
  return (
    <form class="step-settings" noValidate onSubmit={onSubmit(preview)}>
      <label for="url">ページの URL</label>
      <input
        id="url"
        type="url"
        class="field"
        placeholder="https://"
        ref={input}
        value={address.value}
        onInput={(event: Event) => changeAddress((event.currentTarget as HTMLInputElement).value)}
      />
      {!shots.value.length && (
        <span class="preview">
          <Button type="submit" look="outline" disabled={!address.value.trim()}>
            プレビュー
          </Button>
        </span>
      )}
    </form>
  )
}

function FillText({ step, index }: { step: Step; index: number }) {
  const input = useInitialFocus(!step.text)
  return (
    <form onSubmit={onSubmit(check)}>
      <label for="fill-text">入力する文字</label>
      <input
        id="fill-text"
        class="field"
        ref={input}
        value={step.text}
        onInput={(event: Event) =>
          rewriteStep(index, (event.currentTarget as HTMLInputElement).value)
        }
      />
    </form>
  )
}

export function StepSettings({ step, index }: { step: Step; index: number }) {
  const stopsHere = stopped.value !== '' && index === shots.value.length - 1
  return (
    <div class="step-settings">
      {stopsHere && <Alert>{stopped.value}</Alert>}
      {step.kind === 'fill' && step.target && <FillText step={step} index={index} />}
      {step.kind === 'click' && (
        <p>確かめるたびに実際に押すので、購入や送信のボタンは選ばないでください</p>
      )}
      <Button look="quiet" onClick={() => removeStep(index)}>
        この手順を外す
      </Button>
    </div>
  )
}
