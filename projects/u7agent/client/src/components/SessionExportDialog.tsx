import { useEffect, useRef, useState, type FormEvent } from "react";
import { getSessionExportCheck, sessionExportUrl, type ConversationExportOptions } from "../api/conversations";
import {
  CONVERSATION_EXPORT_OPTION_LABELS,
  CONVERSATION_PLAINTEXT_NOTE,
  DEFAULT_CONVERSATION_EXPORT_OPTIONS,
  SESSION_EXPORT_DIALOG_TITLE,
  exportCheckHeadline,
  exportCheckLimitNote,
  exportFailureNote,
} from "../lib/conversationData";
import { startDownload } from "../lib/startDownload";
import type { ConversationExportCheck } from "../types";
import type { ModalDialogHandle } from "./ModalDialog";
import { WorkDialog } from "./WorkDialog";

export type SessionExportDialogProps = {
  sessionId: string;
  spaceId: string;
  title: string;
  /** 一覧の状態から導いた、書き出せない理由。空なら見積りへ進む */
  blockedNote: string;
  singleColumn?: boolean;
  onClose: () => void;
};

type View = { check: ConversationExportCheck } | { error: string } | null;

/**
 * 会話 1 件の一方向エクスポート。開いた時点と選択を変えるたびに見積りを取り、拒否 (実行中・大きすぎる・
 * サンドボックス不通) は保存を始める前にここで示す。保存の開始後はダイアログごと閉じる (docs/conversations-data.md)。
 */
export function SessionExportDialog({
  sessionId,
  spaceId,
  title,
  blockedNote,
  singleColumn = false,
  onClose,
}: SessionExportDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const handleRef = useRef<ModalDialogHandle | null>(null);
  const [options, setOptions] = useState<ConversationExportOptions>(DEFAULT_CONVERSATION_EXPORT_OPTIONS);
  const [view, setView] = useState<View>(null);

  useEffect(() => {
    if (blockedNote) return;
    let stale = false;
    setView(null);
    void getSessionExportCheck(sessionId, spaceId, options).then(
      (check) => {
        if (!stale) setView({ check });
      },
      (error: unknown) => {
        if (!stale) setView({ error: exportFailureNote(error) });
      },
    );
    return () => {
      stale = true;
    };
  }, [sessionId, spaceId, options, blockedNote]);

  const check = view !== null && "check" in view ? view.check : null;
  const reason = blockedNote || (view !== null && "error" in view ? view.error : "");

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (check === null) return;
    startDownload(sessionExportUrl(sessionId, spaceId, options), check.fileName);
    handleRef.current?.requestClose();
  };

  return (
    <WorkDialog
      eyebrow="EXPORT"
      title={SESSION_EXPORT_DIALOG_TITLE}
      busy={false}
      onClose={onClose}
      onSubmit={submit}
      initialFocusRef={cancelRef}
      handleRef={handleRef}
      submit={{ label: "エクスポート", tone: "primary", disabled: check === null }}
      note={
        reason
          ? { text: reason, danger: true }
          : { text: check === null ? "見積りを確認しています…" : check.fileName, danger: false }
      }
      body="dense"
      singleColumn={singleColumn}
    >
      {title ? <p className="break-words text-ink-strong">{title}</p> : null}
      <p className="text-2xs leading-relaxed break-words text-ink-muted">
        この会話を Markdown に書き出し、ZIP で保存します。元の会話は変わりません。
      </p>
      <p className="text-2xs leading-relaxed break-words text-ink-ghost">{CONVERSATION_PLAINTEXT_NOTE}</p>
      <fieldset className="grid gap-1" disabled={blockedNote !== ""}>
        <legend className="text-2xs text-ink-muted">含めるもの</legend>
        {CONVERSATION_EXPORT_OPTION_LABELS.map((item) => (
          <label key={item.key} className="flex items-start gap-2 text-2xs text-ink-strong singleColumn:min-h-11">
            <input
              type="checkbox"
              className="mt-0.5 accent-focus"
              checked={options[item.key]}
              onChange={() => setOptions((previous) => ({ ...previous, [item.key]: !previous[item.key] }))}
            />
            <span className="min-w-0 break-words">
              {item.label}
              <span className="text-ink-faint"> — {item.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {check ? (
        <div className="grid gap-0.5 text-2xs leading-relaxed text-ink-strong">
          <p>{exportCheckHeadline(check)}</p>
          <p className="text-ink-faint">{exportCheckLimitNote(check)}</p>
          {check.warnings.map((text) => (
            <p key={text} className="break-words text-warn-text">
              {text}
            </p>
          ))}
        </div>
      ) : null}
    </WorkDialog>
  );
}
