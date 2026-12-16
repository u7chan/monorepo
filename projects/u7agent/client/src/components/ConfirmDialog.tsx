import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { cn } from "../lib/cn";
import type { DialogRequest } from "../lib/confirmDialog";
import { ModalDialog, type ModalDialogHandle } from "./ModalDialog";
import { ExternalLinkIcon } from "./icons";

export type ConfirmDialogProps = {
  request: DialogRequest;
  /** 実行する側を押した。prompt は入力値、confirm はチェックした id を渡す */
  onConfirm: (value: string, checked: readonly string[]) => void;
  onCancel: () => void;
};

/**
 * 共通の確認ダイアログ。モーダルの標準挙動に任せ、開く前に当たっていた要素へ焦点を戻す。対象名は
 * clamp した独立した行に出し、全文は `title` 属性で読めるようにする。
 */
export function ConfirmDialog({ request, onConfirm, onCancel }: ConfirmDialogProps) {
  const shellRef = useRef<ModalDialogHandle | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [value, setValue] = useState(request.kind === "prompt" ? request.defaultValue : "");
  const initialChecked =
    request.kind === "confirm"
      ? (request.checkboxes ?? []).filter((item) => item.defaultChecked && !item.disabled).map((item) => item.id)
      : [];
  const [checked, setChecked] = useState<readonly string[]>(initialChecked);
  const checkedRef = useRef<readonly string[]>(initialChecked);
  /** 退場を挟んで確定 / 取消を伝える。殻の close は 1 経路なので、どちらを押したかをここで持つ */
  const outcomeRef = useRef<"cancel" | "confirm" | null>(null);

  const toggleChecked = (id: string, next: boolean) => {
    setChecked((current) => {
      const updated = next
        ? current.includes(id)
          ? current
          : [...current, id]
        : current.filter((item) => item !== id);
      checkedRef.current = updated;
      return updated;
    });
  };

  const finish = (outcome: "cancel" | "confirm") => {
    outcomeRef.current = outcome;
    shellRef.current?.requestClose();
  };

  // 初期焦点は取り消し側に置く (破壊的な操作を Enter で確定させない)。prompt は入力欄に置き、現在値を選ぶ
  useEffect(() => {
    if (request.kind === "prompt") {
      inputRef.current?.focus();
      inputRef.current?.select();
      return;
    }
    cancelRef.current?.focus();
  }, [request.kind]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    finish("confirm");
  };

  return (
    <ModalDialog
      label={request.title}
      frame="narrow"
      handleRef={shellRef}
      onClosed={() => {
        const outcome = outcomeRef.current;
        outcomeRef.current = null;
        if (outcome === "confirm") onConfirm(request.kind === "prompt" ? value : "", checkedRef.current);
        else onCancel();
      }}
    >
      <form onSubmit={submit} className="flex flex-col">
        <header className="shrink-0 border-b border-line px-4 py-3">
          <h2 className="text-sm font-semibold text-ink-strong">{request.title}</h2>
        </header>

        <div className="grid min-h-0 content-start gap-2.5 overflow-y-auto px-4 py-3.5 text-xs leading-relaxed">
          {request.subject ? (
            <div className="grid gap-0.5">
              <span className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
                {request.subject.label}
              </span>
              <span className="line-clamp-2 min-w-0 break-words text-ink-strong" title={request.subject.value}>
                {request.subject.value}
              </span>
            </div>
          ) : null}

          {request.body?.map((paragraph) => (
            <p key={paragraph} className="break-words text-ink-soft">
              {paragraph}
            </p>
          ))}

          {request.links?.map((link) => (
            <a
              key={link.href}
              href={link.href}
              target="_blank"
              rel="noreferrer noopener"
              className="link-quiet inline-flex items-center gap-1 text-2xs"
            >
              {link.label}
              <ExternalLinkIcon />
            </a>
          ))}

          {request.kind === "confirm" && request.code ? (
            <div className="grid gap-0.5">
              <span className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
                {request.code.label}
              </span>
              <code className="block truncate rounded-md border border-line bg-soft px-2 py-1.5 text-2xs text-ink-soft">
                {request.code.value}
              </code>
            </div>
          ) : null}

          {request.kind === "confirm" && request.targets && request.targets.items.length > 0 ? (
            <ul className="grid divide-y divide-line overflow-hidden rounded-lg border border-line bg-soft">
              {request.targets.items.map((target, index) => (
                <li key={`${target.label}-${index}`} className="flex min-w-0 items-baseline gap-2 px-2.5 py-1.5">
                  <span className="min-w-0 flex-1 truncate text-ink-soft" title={target.label}>
                    {target.label}
                  </span>
                  {target.note === undefined ? null : (
                    <span className="shrink-0 text-2xs text-ink-muted">{target.note}</span>
                  )}
                </li>
              ))}
              {request.targets.more === undefined || request.targets.more === 0 ? null : (
                <li className="px-2.5 py-1.5 text-2xs text-ink-muted">ほか {request.targets.more} 件</li>
              )}
            </ul>
          ) : null}

          {request.kind === "prompt" ? (
            <div className="grid gap-1">
              <label htmlFor={inputId} className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
                {request.label}
              </label>
              <input
                id={inputId}
                ref={inputRef}
                value={value}
                maxLength={request.maxLength}
                onChange={(event) => setValue(event.currentTarget.value)}
                className="field text-md"
              />
            </div>
          ) : null}

          {request.kind === "confirm"
            ? request.notes?.map((note) => (
                <p key={note} className="break-words text-warn">
                  {note}
                </p>
              ))
            : null}

          {request.kind === "confirm" && request.checkboxes && request.checkboxes.length > 0 ? (
            <div className="grid gap-1.5">
              {request.checkboxes.map((checkbox) => (
                <label
                  key={checkbox.id}
                  className="flex items-start gap-2 text-xs leading-relaxed text-ink-strong singleColumn:min-h-11"
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-focus"
                    checked={checked.includes(checkbox.id)}
                    disabled={checkbox.disabled}
                    onChange={(event) => toggleChecked(checkbox.id, event.currentTarget.checked)}
                  />
                  <span className="min-w-0 break-words">
                    {checkbox.label}
                    {checkbox.description === undefined ? null : (
                      <span className="text-ink-faint"> — {checkbox.description}</span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          ) : null}
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-4 py-3">
          <button
            ref={cancelRef}
            type="button"
            className="btn-quiet singleColumn:min-h-11"
            onClick={() => finish("cancel")}
          >
            {request.cancelLabel ?? "キャンセル"}
          </button>
          <button
            type="submit"
            className={cn(
              "singleColumn:min-h-11",
              request.kind === "confirm" && request.danger ? "btn-danger" : "btn-primary",
            )}
          >
            {request.confirmLabel}
          </button>
        </footer>
      </form>
    </ModalDialog>
  );
}
