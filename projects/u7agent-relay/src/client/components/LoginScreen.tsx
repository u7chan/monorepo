import { useEffect, useState } from "preact/hooks";
import { ApiError, describeError, submitPin } from "../api";

const PIN_LENGTH = 6;

export function LoginScreen(props: {
  mode: "setup" | "login";
  notice: string | null;
  onSuccess: () => void | Promise<void>;
}) {
  const [length, setLength] = useState(0);
  const [newPin, setNewPin] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const setup = props.mode === "setup";

  // ロック中は 1 秒ごとに再描画し、残り時間と入力可否を追随させる。
  useEffect(() => {
    if (lockedUntil === 0) {
      return;
    }

    const timer = setInterval(() => setClock(Date.now()), 1000);

    return () => clearInterval(timer);
  }, [lockedUntil]);

  const lockSeconds = Math.max(0, Math.ceil((lockedUntil - clock) / 1000));
  const locked = lockSeconds > 0;
  const shownMessage = locked
    ? `試行回数が多すぎます。あと ${lockSeconds} 秒待ってください。`
    : (message ?? props.notice);

  const send = async (pin: string) => {
    if (setup && newPin === null) {
      setNewPin(pin);

      return;
    }

    setNewPin(null);

    if (setup && pin !== newPin) {
      setWrong(true);
      setMessage("PIN が一致しません。最初から入力してください。");

      return;
    }

    setBusy(true);

    try {
      await submitPin(setup ? "/api/auth/setup" : "/api/auth/login", pin);
      await props.onSuccess();
    } catch (error) {
      if (error instanceof ApiError && error.code === "rate_limited" && error.retryAfterSeconds) {
        setLockedUntil(Date.now() + error.retryAfterSeconds * 1000);
        setClock(Date.now());
      } else {
        setWrong(error instanceof ApiError && error.code === "invalid_pin");
        setMessage(describeError(error));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (event: Event) => {
    event.preventDefault();

    if (busy || locked) {
      return;
    }

    const form = event.currentTarget as HTMLFormElement;
    await send(String(new FormData(form).get("pin")));
    form.reset();
    setLength(0);
  };

  const handleInput = (event: Event) => {
    const input = event.currentTarget as HTMLInputElement;
    input.value = input.value.replace(/[^0-9]/g, "");
    setLength(input.value.length);
    setWrong(false);
    setMessage(null);

    if (input.value.length === PIN_LENGTH) {
      input.form?.requestSubmit();
    }
  };

  const moveCaretToEnd = (event: Event) => {
    const input = event.currentTarget as HTMLInputElement;
    input.setSelectionRange(input.value.length, input.value.length);
  };

  return (
    <main>
      <form class="pin-form" onSubmit={handleSubmit}>
        <h1>u7agent Relay</h1>
        {/* PIN だけの入口でもパスワードマネージャーが同じ項目として扱えるよう、利用者名を隠しで置く。 */}
        <input type="text" name="username" autocomplete="username" value="u7agent-relay" readOnly hidden />
        <label for="pin">
          {!setup ? "PIN（6桁）" : newPin === null ? "新しい PIN（6桁）" : "確認のためもう一度（6桁）"}
        </label>
        <div class="pin-digits" data-wrong={String(wrong)}>
          <input
            id="pin"
            name="pin"
            type="password"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={PIN_LENGTH}
            autocomplete={setup ? "new-password" : "current-password"}
            readOnly={busy || locked}
            required
            onInput={handleInput}
            onClick={moveCaretToEnd}
          />
          {Array.from({ length: PIN_LENGTH }, (_, index) => (
            <span
              key={index}
              data-current={String(index === Math.min(length, PIN_LENGTH - 1))}
              data-filled={String(index < length)}
            />
          ))}
        </div>
        <p class="error" role="alert">
          {shownMessage}
        </p>
      </form>
    </main>
  );
}
