/** @jsxImportSource hono/jsx/dom */
import { useEffect, useRef, useState } from 'hono/jsx'

const LENGTH = 6

export function PinScreen({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const input = useRef<HTMLInputElement | null>(null)
  const [length, setLength] = useState(0)
  const [firstPin, setFirstPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => input.current?.focus(), [])

  const clear = () => {
    if (input.current) input.current.value = ''
    setLength(0)
  }

  const send = async (pin: string) => {
    setBusy(true)
    try {
      const response = await fetch(setup ? '/api/auth/setup' : '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      })
      if (response.ok || response.status === 409) return onDone()
      const body = (await response.json()) as { error?: string }
      throw new Error(body.error)
    } catch (cause) {
      clear()
      setFirstPin('')
      setError((cause instanceof Error && cause.message) || '通信に失敗しました。')
    } finally {
      setBusy(false)
    }
  }

  const submit = (event: Event) => {
    event.preventDefault()
    const pin = input.current?.value ?? ''
    if (busy || pin.length !== LENGTH) return
    if (!setup || pin === firstPin) return void send(pin)
    clear()
    setFirstPin(firstPin ? '' : pin)
    setError(firstPin ? 'PIN が一致しません。最初から入力してください。' : '')
  }

  const change = () => {
    const element = input.current!
    element.value = element.value.replace(/\D/g, '')
    setLength(element.value.length)
    if (element.value) setError('')
    if (element.value.length === LENGTH) element.form?.requestSubmit()
  }

  return (
    <main>
      <form class="pin" onSubmit={submit}>
        <h1>文字起こし</h1>
        <input type="text" name="username" autocomplete="username" value="haas-asr" readonly hidden />
        <label for="pin">{!setup ? 'PIN（6 桁）' : firstPin ? '確認のためもう一度（6 桁）' : '新しい PIN（6 桁）'}</label>
        <div class={error ? 'digits wrong' : 'digits'}>
          <input
            ref={input}
            id="pin"
            type="password"
            inputmode="numeric"
            maxlength={LENGTH}
            autocomplete={setup ? 'new-password' : 'current-password'}
            readonly={busy}
            onInput={change}
          />
          {Array.from({ length: LENGTH }, (_, index) => (
            <span
              key={index}
              class={`${index < length ? 'filled' : ''} ${index === Math.min(length, LENGTH - 1) ? 'current' : ''}`}
              aria-hidden="true"
            />
          ))}
        </div>
        <p class={error ? 'error open' : 'error'} role="alert"><span>{error}</span></p>
      </form>
    </main>
  )
}
