import type { ComponentChildren } from "preact";
import { useId, useLayoutEffect, useRef } from "preact/hooks";
import { useAction } from "../use-action";
import { Icon } from "./Icon";

export function Dialog(props: {
  title: string;
  dismissible?: boolean;
  onClose: () => void;
  children: ComponentChildren;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const dismissible = props.dismissible ?? true;

  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();

    return () => dialog?.close();
  }, []);

  const handleCancel = (event: Event) => {
    event.preventDefault();

    if (dismissible) {
      props.onClose();
    }
  };

  // Esc の連打は cancel で止められず、ブラウザーが直接閉じる。閉じてはいけない間は開き直す。
  const handleClose = () => {
    const dialog = ref.current;

    if (!dialog?.isConnected || dialog.open) {
      return;
    }

    if (dismissible) {
      props.onClose();
    } else {
      dialog.showModal();
    }
  };

  return (
    <dialog ref={ref} class="dialog" aria-labelledby={titleId} onCancel={handleCancel} onClose={handleClose}>
      <header class="dialog-head">
        {/* 入力欄へ自動でフォーカスすると、スマホではキーボードがシートを覆うため、見出しに当てる。 */}
        <h2 id={titleId} tabIndex={-1} autofocus>
          {props.title}
        </h2>
        {dismissible ? (
          <button class="icon-button" type="button" aria-label="閉じる" onClick={props.onClose}>
            <Icon name="close" />
          </button>
        ) : null}
      </header>
      {props.children}
    </dialog>
  );
}

export function ConfirmDialog(props: {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  onError: (error: unknown) => void;
}) {
  const { busy, error, run } = useAction(props.onError);

  return (
    <Dialog title={props.title} dismissible={!busy} onClose={props.onClose}>
      <p class="muted">{props.description}</p>
      <FormError message={error} />
      <div class="dialog-actions">
        <button class="button" type="button" disabled={busy} onClick={props.onClose}>
          キャンセル
        </button>
        <button class="button danger-solid" type="button" disabled={busy} onClick={() => void run(props.onConfirm)}>
          {busy ? "処理中…" : props.confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}

export function FormError(props: { message: string | null }) {
  return props.message ? (
    <p class="form-error" role="alert">
      {props.message}
    </p>
  ) : null;
}
