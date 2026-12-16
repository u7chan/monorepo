import { useId, useRef, useState, type FormEvent } from "react";
import type { ContentKeyActionResult } from "../../hooks/useContentSettings";
import { cn } from "../../lib/cn";
import { API_KEY_MIN_LENGTH, validateApiKey } from "../../lib/modelSettings";
import { RunSpinnerIcon, TrashIcon } from "../icons";
import type { ModalDialogHandle } from "../ModalDialog";
import { WorkDialog } from "../WorkDialog";

export type ContentKeyRemoveOutcome = { kind: "removed" } | { kind: "cancelled" } | { kind: "failed"; error: string };

export type ContentKeyDialogProps = {
  keyStored: boolean;
  apiKey: string;
  busy: boolean;
  runtimeAvailable: boolean;
  providerName: string;
  singleColumn?: boolean;
  onChange: (value: string) => void;
  onSubmit: () => Promise<ContentKeyActionResult>;
  onRemove: () => Promise<ContentKeyRemoveOutcome>;
  onClose: () => void;
};

/** コンテンツ生成 APIキーの登録・上書き・削除ダイアログ。保存値は再表示せず下書きから始める */
export function ContentKeyDialog({
  keyStored,
  apiKey,
  busy,
  runtimeAvailable,
  providerName,
  singleColumn = false,
  onChange,
  onSubmit,
  onRemove,
  onClose,
}: ContentKeyDialogProps) {
  const inputId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const shellRef = useRef<ModalDialogHandle | null>(null);
  // 遅れて届くページ再読み込みの応答で消されないよう、キー操作の失敗理由はモーダル自身が持つ
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"save" | "remove" | null>(null);

  const dialogBusy = busy || pending !== null;
  const canSave = runtimeAvailable && !dialogBusy && apiKey.length > 0;
  const footerNote = error ? { text: error, danger: true } : undefined;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave || pending !== null) return;
    const invalid = validateApiKey(apiKey);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError(null);
    void (async () => {
      setPending("save");
      try {
        const result = await onSubmit();
        if (result.ok) shellRef.current?.requestClose();
        else setError(result.error);
      } finally {
        setPending(null);
      }
    })();
  };

  const handleRemove = async () => {
    if (!runtimeAvailable || dialogBusy) return;
    setError(null);
    setPending("remove");
    try {
      const outcome = await onRemove();
      if (outcome.kind === "removed") shellRef.current?.requestClose();
      else if (outcome.kind === "failed") setError(outcome.error);
    } finally {
      setPending(null);
    }
  };

  return (
    <WorkDialog
      eyebrow="CONTENT"
      title="コンテンツ生成のAPIキー"
      busy={dialogBusy}
      handleRef={shellRef}
      onClose={onClose}
      onSubmit={handleSubmit}
      initialFocusRef={cancelRef}
      note={footerNote}
      submit={{
        label: keyStored ? "上書き保存" : "保存",
        tone: "primary",
        disabled: !canSave,
        busy: pending === "save",
      }}
      leadingAction={
        keyStored ? (
          <button
            type="button"
            className="btn-quiet text-danger-text singleColumn:min-h-11"
            disabled={!runtimeAvailable || dialogBusy}
            aria-busy={pending === "remove"}
            onClick={() => void handleRemove()}
          >
            {pending === "remove" ? <RunSpinnerIcon /> : <TrashIcon />}
            削除
          </button>
        ) : undefined
      }
      width="wide"
      body="fields"
      singleColumn={singleColumn}
    >
      {runtimeAvailable ? null : (
        <p role="alert" className="rounded-lg border border-warn/40 bg-raised px-2.5 py-2 text-2xs text-warn">
          ランタイムが利用できないため、コンテンツ生成のAPIキーの登録・上書き・削除はできません。サーバーの起動ログを確認してください。
        </p>
      )}
      <div className="grid gap-1.5">
        <label htmlFor={inputId} className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
          APIキー
        </label>
        <input
          id={inputId}
          className={cn("field", singleColumn ? "text-md" : "text-xs")}
          type="password"
          value={apiKey}
          placeholder={keyStored ? "新しいコンテンツ生成のAPIキー（上書き）" : "コンテンツ生成のAPIキー"}
          aria-label="コンテンツ生成のAPIキー"
          autoComplete="off"
          spellCheck={false}
          disabled={!runtimeAvailable || dialogBusy}
          onChange={(event) => {
            setError(null);
            onChange(event.currentTarget.value);
          }}
        />
        <p className="text-1xs leading-relaxed text-ink-muted">
          {providerName} のコンテンツ生成（画像 / 音声 /
          BGM）で共有するキーです。プロバイダータブで登録したキーとは別に管理し、流用しません。キーは{" "}
          {API_KEY_MIN_LENGTH} 文字以上で入力します。
        </p>
      </div>
    </WorkDialog>
  );
}
