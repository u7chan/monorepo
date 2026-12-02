import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CONVERSATION_RESET_APPLYING_LABEL,
  CONVERSATION_RESET_APPLY_LABEL,
  CONVERSATION_RESET_CHECK_LABEL,
  CONVERSATION_RESET_DIALOG_TITLE,
  CONVERSATION_RESET_KEPT_NOTE,
  CONVERSATION_RESET_RETRY_LABEL,
  CONVERSATION_RESET_SUMMARY,
  resetCautions,
  resetCheckRows,
  resetResultSummary,
} from "../../lib/conversationData";
import type { ConversationResetFlow } from "../../lib/conversationDataFlow";
import { WorkDialog } from "../WorkDialog";

export type ConversationResetDialogProps = {
  flow: Exclude<ConversationResetFlow, { status: "idle" | "checking" }>;
  /** 対象の表示名 ("すべてのスペース" / スペース名)。削除の範囲を確認の前に読ませる */
  scopeLabel: string;
  singleColumn?: boolean;
  onApply: () => void;
  onClose: () => void;
};

/**
 * 会話の全削除の確認と結果。件数・注意・残るものを出し、確認のチェックを必須にする。一部が残った結果は
 * 同じ範囲の再実行を主ボタンに残し、全部消えたときは出口をヘッダーの X だけにする (docs/ui-layout.md)。
 */
export function ConversationResetDialog({
  flow,
  scopeLabel,
  singleColumn = false,
  onApply,
  onClose,
}: ConversationResetDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const headerCloseRef = useRef<HTMLButtonElement>(null);
  const [confirmed, setConfirmed] = useState(false);
  const busy = flow.status === "applying";
  const done = flow.status === "done";
  const remaining = flow.status === "done" && !flow.result.complete;
  const finished = done && !remaining;

  useEffect(() => {
    if (finished) headerCloseRef.current?.focus();
  }, [finished]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if ((flow.status === "confirm" && confirmed) || remaining) onApply();
  };

  const rows = resetCheckRows(flow.check);
  const cautions = resetCautions(flow.check);

  return (
    <WorkDialog
      eyebrow="CONVERSATIONS"
      title={CONVERSATION_RESET_DIALOG_TITLE}
      busy={busy}
      onClose={onClose}
      onSubmit={submit}
      initialFocusRef={cancelRef}
      closeButtonRef={headerCloseRef}
      submit={
        finished
          ? undefined
          : {
              label: busy
                ? CONVERSATION_RESET_APPLYING_LABEL
                : remaining
                  ? CONVERSATION_RESET_RETRY_LABEL
                  : CONVERSATION_RESET_APPLY_LABEL,
              tone: "danger",
              disabled: busy || (!remaining && !confirmed),
            }
      }
      {...(flow.status === "confirm" && flow.error ? { note: { text: flow.error, danger: true } } : {})}
      width="wide"
      body="dense"
      singleColumn={singleColumn}
    >
      {flow.status === "done" ? (
        <>
          <p role="status" className="break-words text-ink-strong">
            {resetResultSummary(flow.result)}
          </p>
          {flow.result.failed.length > 0 ? (
            <ul className="grid gap-1 text-2xs leading-relaxed text-danger-text">
              {flow.result.failed.map((item) => (
                <li key={item.target} className="break-words">
                  {item.target}: {item.reason}
                </li>
              ))}
            </ul>
          ) : null}
          {remaining ? (
            <p className="text-2xs leading-relaxed break-words text-ink-muted">
              消せなかったものだけを、同じ範囲でもう一度削除できます。
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p className="break-words text-ink-soft">{CONVERSATION_RESET_SUMMARY}</p>
          <p className="break-words text-ink-strong">対象: {scopeLabel}</p>
          {rows.length > 0 ? (
            <dl className="grid gap-0.5 text-ink-strong">
              {rows.map((row) => (
                <div key={row.label} className="flex gap-3">
                  <dt className="text-ink-muted">{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-2xs leading-relaxed break-words text-ink-muted">削除できる会話はありません。</p>
          )}
          {flow.body.deleteSpaces === true && flow.check.spaces > 0 ? (
            <p className="text-2xs leading-relaxed break-words text-ink-muted">
              追加スペースの行も削除します。選択中のスペースが消えるときは、閉じた後に既定のスペースへ移ります。
            </p>
          ) : null}
          {cautions.length > 0 ? (
            <ul className="grid gap-1 text-2xs leading-relaxed text-warn-text">
              {cautions.map((text) => (
                <li key={text} className="break-words">
                  {text}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="text-2xs leading-relaxed break-words text-ink-muted">{CONVERSATION_RESET_KEPT_NOTE}</p>
          <label className="flex items-start gap-2 rounded-lg border border-warn/50 bg-warn/10 px-2.5 py-2 text-2xs leading-relaxed text-ink-strong">
            <input
              type="checkbox"
              className="mt-0.5 accent-focus"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.currentTarget.checked)}
            />
            <span className="min-w-0 break-words">{CONVERSATION_RESET_CHECK_LABEL}</span>
          </label>
        </>
      )}
    </WorkDialog>
  );
}
