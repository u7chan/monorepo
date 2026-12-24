import { useState } from 'hono/jsx/dom'
import { Brand } from '../ui/brand'
import {
  authError,
  clearPinError,
  newPin,
  registered,
  submitPin,
  submittingPin,
  wrongPin,
} from './auth-store'
import './pin-form.css'

const pinLength = 6

function pinLabel() {
  if (registered.value) return 'PIN（6桁）'
  return newPin.value ? '確認のためもう一度（6桁）' : '新しいPIN（6桁）'
}

export function PinForm() {
  const [length, setLength] = useState(0)
  return (
    <form
      class="pin-form"
      onSubmit={async (event: Event) => {
        event.preventDefault()
        if (submittingPin.value) return
        const form = event.currentTarget as HTMLFormElement
        await submitPin(String(new FormData(form).get('pin')))
        form.reset()
        setLength(0)
      }}
    >
      <Brand />
      <label for="pin">{pinLabel()}</label>
      <div class="digits" data-wrong={String(wrongPin.value)}>
        <input
          id="pin"
          name="pin"
          type="password"
          inputMode="numeric"
          pattern="[0-9]{6}"
          maxLength={pinLength}
          readOnly={submittingPin.value}
          required
          autoComplete={registered.value ? 'current-password' : 'new-password'}
          onInput={(event: Event) => {
            clearPinError()
            const input = event.currentTarget as HTMLInputElement
            input.value = input.value.replace(/[^0-9]/g, '')
            setLength(input.value.length)
            if (input.value.length === pinLength) input.form?.requestSubmit()
          }}
          onClick={(event: Event) => {
            const input = event.currentTarget as HTMLInputElement
            input.setSelectionRange(input.value.length, input.value.length)
          }}
        />
        {Array.from({ length: pinLength }, (_, index) => (
          <span
            key={index}
            data-current={String(index === Math.min(length, pinLength - 1))}
            data-filled={String(index < length)}
          />
        ))}
      </div>
      <p role="alert">{authError.value}</p>
    </form>
  )
}
