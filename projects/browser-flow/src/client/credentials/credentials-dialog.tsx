import { useEffect, useRef } from 'hono/jsx/dom'
import { flowList } from '../flows/flows-store'
import { Alert } from '../ui/alert'
import { Button } from '../ui/button'
import './credentials-dialog.css'
import {
  closeCredentials,
  credentialError,
  credentialName,
  credentialValue,
  managing,
  registeredNames,
  removeCredential,
  removing,
  saveCredential,
  sendingCredential,
  startOverwriting,
} from './credentials-store'

const textOf = (event: Event) => (event.currentTarget as HTMLInputElement).value

type RegisteredProps = { name: string; canOverwrite: boolean; onOverwrite: () => void }

function Registered({ name, canOverwrite, onOverwrite }: RegisteredProps) {
  const busy = sendingCredential.value
  return (
    <li>
      <span class="name">
        {name}
        <small>{removing.value === name ? '元に戻せません' : '設定済み'}</small>
      </span>
      {removing.value === name ? (
        <>
          <Button
            look="quiet"
            onClick={() => {
              removing.value = null
            }}
          >
            やめる
          </Button>
          <Button look="danger" disabled={busy} onClick={() => void removeCredential(name)}>
            削除
          </Button>
        </>
      ) : (
        <>
          <Button look="quiet" disabled={busy || !canOverwrite} onClick={onOverwrite}>
            上書き
          </Button>
          <Button
            look="quiet"
            disabled={busy}
            onClick={() => {
              removing.value = name
            }}
          >
            削除
          </Button>
        </>
      )}
    </li>
  )
}

function CredentialForm({ names }: { names: string[] }) {
  const name = credentialName.value.trim()
  return (
    <form
      onSubmit={(event: Event) => {
        event.preventDefault()
        void saveCredential()
      }}
    >
      <label for="credential-name">Key</label>
      <input
        id="credential-name"
        class="field"
        maxLength={40}
        autoComplete="off"
        placeholder="例: パスワード"
        value={credentialName.value}
        onInput={(event: Event) => {
          credentialName.value = textOf(event)
        }}
      />
      <label for="credential-value">Value</label>
      <input
        id="credential-value"
        class="field"
        type="password"
        autoComplete="new-password"
        value={credentialValue.value}
        onInput={(event: Event) => {
          credentialValue.value = textOf(event)
        }}
      />
      <Button
        type="submit"
        disabled={sendingCredential.value || !name || !credentialValue.value.trim()}
      >
        {names.includes(name) ? '上書き' : '登録'}
      </Button>
    </form>
  )
}

export function CredentialsDialog() {
  const dialog = useRef<HTMLDialogElement>(null)
  const target = managing.value
  const isOpen = target !== null
  useEffect(() => {
    if (isOpen) dialog.current?.showModal()
    else dialog.current?.close()
  }, [isOpen])
  const keyProblem = flowList.value?.secretKeyProblem
  const names = target ? registeredNames(target.owner, target.origin) : []
  return (
    <dialog
      ref={dialog}
      class="credentials-dialog"
      aria-labelledby="credentials-title"
      onClose={closeCredentials}
    >
      <h2 id="credentials-title">シークレット</h2>
      <p>{target?.origin} でだけ使えます。登録した値は、あとから見られません。</p>
      {credentialError.value && <Alert>{credentialError.value}</Alert>}
      {names.length > 0 && (
        <ul>
          {names.map((name) => (
            <Registered
              key={name}
              name={name}
              canOverwrite={!keyProblem}
              onOverwrite={() => {
                startOverwriting(name)
                dialog.current?.querySelector<HTMLInputElement>('#credential-value')?.focus()
              }}
            />
          ))}
        </ul>
      )}
      {keyProblem ? <Alert>{keyProblem}</Alert> : <CredentialForm names={names} />}
      <div class="close">
        <Button look="outline" onClick={() => dialog.current?.close()}>
          閉じる
        </Button>
      </div>
    </dialog>
  )
}
