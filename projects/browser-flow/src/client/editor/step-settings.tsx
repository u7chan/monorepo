import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { EyeIcon, KeyIcon } from '../ui/icons'
import { useInitialFocus } from '../ui/use-initial-focus'
import {
  address,
  changeInput,
  changeAddress,
  check,
  credentialNames,
  manageCredentials,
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
            <EyeIcon />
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

function FillCredential({ step, index }: { step: Step; index: number }) {
  const names = credentialNames()
  const missing = step.credential && !names.includes(step.credential) ? step.credential : ''
  return (
    <div class="credential">
      <label for="fill-credential">入力するシークレット</label>
      <select
        id="fill-credential"
        class="field"
        onChange={(event: Event) =>
          changeInput(index, (event.currentTarget as HTMLSelectElement).value)
        }
      >
        <option value="" selected={!step.credential}>
          {names.length ? '選んでください' : 'まだ登録していません'}
        </option>
        {missing && (
          <option value={missing} selected>
            {missing}（未登録）
          </option>
        )}
        {names.map((name) => (
          <option key={name} value={name} selected={name === step.credential}>
            {name}
          </option>
        ))}
      </select>
      <Button
        look="outline"
        disabled={!address.value.trim()}
        onClick={() => manageCredentials(step.id)}
      >
        <KeyIcon />
        シークレットを設定
      </Button>
      <p>
        確かめるたびに、実際に入力します。ログインに失敗したまま繰り返すと、アカウントがロックされることがあります
      </p>
    </div>
  )
}

function FillInput({ step, index }: { step: Step; index: number }) {
  const isCredential = step.credential !== null
  return (
    <>
      <div class="inputs" role="group" aria-label="入力するもの">
        <button
          type="button"
          aria-pressed={String(!isCredential)}
          onClick={() => isCredential && changeInput(index, null)}
        >
          文字
        </button>
        <button
          type="button"
          aria-pressed={String(isCredential)}
          onClick={() => !isCredential && changeInput(index, '')}
        >
          シークレット
        </button>
      </div>
      {isCredential ? (
        <FillCredential step={step} index={index} />
      ) : (
        <FillText step={step} index={index} />
      )}
    </>
  )
}

export function StepSettings({ step, index }: { step: Step; index: number }) {
  const stopsHere = stopped.value !== '' && index === shots.value.length - 1
  return (
    <div class="step-settings">
      {stopsHere && <Alert>{stopped.value}</Alert>}
      {step.kind === 'fill' && step.target && <FillInput step={step} index={index} />}
      {step.kind === 'click' && (
        <p>確かめるたびに実際に押すので、購入や送信のボタンは選ばないでください</p>
      )}
      <Button look="quiet" onClick={() => removeStep(index)}>
        この手順を外す
      </Button>
    </div>
  )
}
