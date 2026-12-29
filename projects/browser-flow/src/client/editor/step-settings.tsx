import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import { PickedValues } from './picked-values'
import { CheckButton } from './check-button'
import { EyeIcon, KeyIcon } from '../ui/icons'
import { useInitialFocus } from '../ui/use-initial-focus'
import { Choices } from '../ui/choices'
import {
  address,
  changeInput,
  changeAddress,
  check,
  credentialNames,
  manageCredentials,
  hasLoginEnd,
  markLoginEnd,
  setLoginRetry,
  preview,
  rewriteStep,
  shots,
  steps,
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
    <form onSubmit={onSubmit(() => check())}>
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

function MoveUrl({ step, index }: { step: Step; index: number }) {
  const input = useInitialFocus(!step.text)
  return (
    <form noValidate onSubmit={onSubmit(() => check())}>
      <label for="move-url">開くページの URL</label>
      <input
        id="move-url"
        type="url"
        class="field"
        placeholder="https://"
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
        確かめるときに、実際に入力します。ログインに失敗したまま繰り返すと、アカウントがロックされることがあります
      </p>
    </div>
  )
}

function FillInput({ step, index }: { step: Step; index: number }) {
  const isCredential = step.credential !== null
  return (
    <>
      <Choices
        label="入力するもの"
        choices={[
          { label: '文字', isChosen: !isCredential, choose: () => changeInput(index, null) },
          { label: 'シークレット', isChosen: isCredential, choose: () => changeInput(index, '') },
        ]}
      />
      {isCredential ? (
        <FillCredential step={step} index={index} />
      ) : (
        <FillText step={step} index={index} />
      )}
    </>
  )
}

function LoginEnd({ step, index }: { step: Step; index: number }) {
  if (hasLoginEnd() && !step.endsLogin) return null
  const takesBefore = steps.value.slice(0, index).some(({ kind }) => kind === 'extract')
  return (
    <div class="login-end">
      {!step.endsLogin && (
        <label>
          <input
            type="checkbox"
            aria-describedby="login-end-note"
            onChange={() => markLoginEnd(index, true)}
          />
          ここまでがログイン
        </label>
      )}
      <p id="login-end-note">
        次からは、ログイン済みの状態で始めます。最後に使ってから 15
        分たつか、ログインが切れていたら、ログインからやり直します
      </p>
      {step.endsLogin && takesBefore && (
        <p>この手順より前で値を取得しているので、今は毎回ログインします</p>
      )}
      {step.endsLogin && !takesBefore && (
        <>
          <label>
            <input
              type="checkbox"
              checked={!!step.retriesLogin}
              aria-describedby="login-retry-note"
              onChange={(event: Event) =>
                setLoginRetry(index, (event.currentTarget as HTMLInputElement).checked)
              }
            />
            失敗したらログインからやり直す
          </label>
          <p id="login-retry-note">
            ログイン済みの状態で始めて失敗したとき、覚えたログインを消して 1
            回だけやり直します。このあとの「押す」や「入力する」も、もう一度行います
          </p>
        </>
      )}
      {step.endsLogin && (
        <div class="again">
          <CheckButton look="outline" fresh />
        </div>
      )}
    </div>
  )
}

export function StepSettings({ step, index }: { step: Step; index: number }) {
  const stopsHere = stopped.value !== '' && index === shots.value.length - 1
  if (step.kind === 'extract') return <PickedValues />
  return (
    <div class="step-settings">
      {stopsHere && <Alert>{stopped.value}</Alert>}
      {step.kind === 'goto' && <MoveUrl step={step} index={index} />}
      {step.kind === 'fill' && step.target && <FillInput step={step} index={index} />}
      {step.kind === 'click' && (
        <p>確かめるたびに実際に押すので、購入や送信のボタンは選ばないでください</p>
      )}
      {step.kind === 'click' && step.target && <LoginEnd step={step} index={index} />}
    </div>
  )
}
