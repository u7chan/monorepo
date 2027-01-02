import { cn } from "../lib/cn";
import { GITHUB_PIN_LENGTH, pinDigits } from "../lib/githubSettings";

/** 承認用の PIN。マスごとに入力欄を分けると、貼り付けと削除と読み上げが壊れるため、1 つの欄を上に重ねる */
export function PinInput({
  label,
  value,
  disabled = false,
  onChange,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange: (pin: string) => void;
}) {
  const active = Math.min(value.length, GITHUB_PIN_LENGTH - 1);
  return (
    <label className="grid min-w-0 gap-1">
      <span className="text-2xs text-ink-faint">{label}</span>
      <span className={cn("group relative grid w-full max-w-72 grid-cols-6 gap-1.5", disabled && "opacity-45")}>
        {Array.from({ length: GITHUB_PIN_LENGTH }, (_, at) => (
          <span
            key={at}
            aria-hidden
            className={cn(
              "grid h-11 min-w-0 place-items-center rounded-lg border border-line bg-raised transition-colors",
              at === active &&
                "group-focus-within:border-focus group-focus-within:ring-1 group-focus-within:ring-focus group-focus-within:ring-inset",
            )}
          >
            {at < value.length ? <span className="size-2.5 rounded-full bg-ink" /> : null}
          </span>
        ))}
        <input
          // 16px 未満だと iOS がフォーカス時に画面を拡大する
          className="absolute inset-0 size-full cursor-text text-base opacity-0"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={value}
          // disabled にするとフォーカスが外れ、間違えた後に打ち直せない
          readOnly={disabled}
          onChange={(event) => onChange(pinDigits(event.currentTarget.value))}
          onSelect={(event) => {
            // カーソルは見えないので、途中に置かせない。全選択は残す
            const { selectionStart: start, selectionEnd: end } = event.currentTarget;
            if (start === end && end !== value.length) {
              event.currentTarget.setSelectionRange(value.length, value.length);
            }
          }}
        />
      </span>
    </label>
  );
}
