import { useEffect, useRef, useState, type FormEvent } from "react";
import type { PromptDef } from "../../types";
import {
  BUILTIN_PROMPT_READONLY_NOTE,
  PROMPT_LABEL_MAX,
  PROMPT_TEXT_MAX,
  PROMPT_USAGE_PREVIEW_LIMIT,
  promptDeleteBlockedReason,
  promptDraftError,
  promptUsageLabel,
  promptUsagePreview,
  type PromptDraft,
} from "../../lib/promptSettings";
import { SettingsNoteRow } from "../SettingsNoteRow";
import { CheckIcon, TrashIcon } from "../icons";

/**
 * マスタ 1 件の面。自作だけ編集でき、組み込みは読み取り専用の閲覧にする (操作ごと出さない)。
 * 下書きはページが持つので、一覧へ戻っても未保存の入力は消えない。
 */
export function PromptDetail({
  prompt,
  draft,
  onDraftChange,
  onSave,
  onDelete,
  saving,
  note,
}: {
  /** undefined は新規作成 */
  prompt: PromptDef | undefined;
  draft: PromptDraft;
  onDraftChange: (patch: Partial<PromptDraft>) => void;
  onSave: () => void;
  onDelete: () => void;
  saving: boolean;
  /** 並列表示ではページ下部に出すため渡さない (二重に積まない) */
  note?: { text: string; error: boolean };
}) {
  const builtin = prompt?.kind === "builtin";
  const error = promptDraftError(draft);
  // 使用中 / 組み込みは削除できない。理由は押せないボタンの隣に出す (押してから 409 で知らない)
  const deleteBlockedReason = prompt === undefined ? undefined : promptDeleteBlockedReason(prompt);
  const scrollRef = useRef<HTMLDivElement>(null);
  const promptId = prompt?.id;
  // 別のマスタへ切り替えたときだけ詳細本文のスクロールを先頭へ戻す (同じ本文の編集中は位置を保つ)
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [promptId]);
  const usedBy = prompt?.usedBy ?? [];
  const [usageExpanded, setUsageExpanded] = useState(false);
  const [usagePromptId, setUsagePromptId] = useState<string | undefined>(promptId);
  if (usagePromptId !== promptId) {
    setUsagePromptId(promptId);
    if (usageExpanded) setUsageExpanded(false);
  }
  const usagePreview = promptUsagePreview(usedBy, usageExpanded);
  const usageCollapsible = usedBy.length > PROMPT_USAGE_PREVIEW_LIMIT;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (builtin || error) return;
    onSave();
  };

  const usage = (
    <section className="grid shrink-0 gap-1.5">
      <div className="flex items-baseline gap-1.5">
        <h3 className="text-2xs font-semibold text-ink-soft">使用先</h3>
        {usedBy.length > 0 ? <span className="text-2xs text-ink-muted tabular-nums">{usedBy.length} 体</span> : null}
      </div>
      {usedBy.length === 0 ? (
        <p className="text-2xs leading-4 text-ink-faint">使用しているエージェントはありません。</p>
      ) : (
        <ul className="flex flex-wrap items-center gap-1.5">
          {usagePreview.visible.map((entry) => {
            const label = promptUsageLabel(entry);
            return (
              <li
                key={entry.agentId}
                title={label}
                className="inline-flex max-w-full min-w-0 items-center rounded-md border border-line bg-soft px-2 py-0.5 text-2xs leading-5 text-ink-strong singleColumn:py-1"
              >
                <span className="truncate">{label}</span>
              </li>
            );
          })}
          {usageCollapsible ? (
            <li>
              <button
                type="button"
                aria-expanded={usageExpanded}
                onClick={() => setUsageExpanded((open) => !open)}
                className="inline-flex cursor-pointer items-center rounded-md border border-dashed border-line-strong px-2 py-0.5 text-2xs leading-5 text-accent-text transition-colors hover:border-accent/50 hover:bg-hover singleColumn:px-2.5 singleColumn:py-1"
              >
                {usageExpanded ? "折りたたむ" : `他 ${usagePreview.hiddenCount} 体を表示`}
              </button>
            </li>
          ) : null}
        </ul>
      )}
      <p className="text-2xs leading-relaxed text-ink-faint">
        使用中のマスタは削除できません。エージェントの「定型」タブで紐づけを解除すると削除できます。
      </p>
    </section>
  );

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        {/* 詳細本文のスクロールはここ 1 本にまとめる。余白は内側に置き、flex スクロール末尾の潰れを避ける */}
        <div
          ref={scrollRef}
          className="flex min-h-0 flex-1 scrollbar-thin flex-col overflow-x-hidden overflow-y-auto px-4"
        >
          <div className="mx-auto flex w-full max-w-3xl shrink-0 grow flex-col gap-3 py-3">
            {builtin ? (
              <div className="grid shrink-0 gap-2 rounded-lg border border-line bg-soft px-2.5 py-2">
                <div className="grid gap-0.5">
                  <span className="text-2xs font-semibold text-ink-soft">ラベル</span>
                  <span className="text-xs break-words text-ink-strong">{prompt?.label}</span>
                </div>
                <div className="grid gap-0.5">
                  <span className="text-2xs font-semibold text-ink-soft">プロンプト</span>
                  <span className="text-xs leading-relaxed break-words whitespace-pre-wrap text-ink-soft">
                    {prompt?.prompt}
                  </span>
                </div>
                <p className="border-t border-line pt-2 text-2xs leading-relaxed text-ink-faint">
                  {BUILTIN_PROMPT_READONLY_NOTE}
                </p>
              </div>
            ) : (
              <>
                <label className="grid shrink-0 gap-1 text-1xs text-ink-soft">
                  <span className="flex items-baseline justify-between gap-2">
                    <span>ラベル</span>
                    <span className="text-ink-ghost tabular-nums">
                      {draft.label.length} / {PROMPT_LABEL_MAX}
                    </span>
                  </span>
                  <input
                    className="field text-xs singleColumn:text-md"
                    required
                    maxLength={PROMPT_LABEL_MAX}
                    placeholder="空の会話に出すボタンの文言"
                    value={draft.label}
                    onChange={(event) => {
                      const label = event.currentTarget.value;
                      onDraftChange({ label });
                    }}
                  />
                </label>
                <label className="flex shrink-0 grow flex-col gap-1 text-1xs text-ink-soft">
                  <span className="flex shrink-0 items-baseline justify-between gap-2">
                    <span>プロンプト</span>
                    <span className="text-ink-ghost tabular-nums">
                      {draft.prompt.length} / {PROMPT_TEXT_MAX}
                    </span>
                  </span>
                  {/* 高さ上限を外し、空き領域を満たしつつ長い本文は全文へ伸ばして外側の 1 本でスクロールする */}
                  <textarea
                    className="field field-sizing-content min-h-40 shrink-0 grow resize-none text-xs leading-relaxed singleColumn:text-md"
                    rows={6}
                    required
                    maxLength={PROMPT_TEXT_MAX}
                    placeholder="送信する本文"
                    value={draft.prompt}
                    onChange={(event) => {
                      const promptText = event.currentTarget.value;
                      onDraftChange({ prompt: promptText });
                    }}
                  />
                </label>
                <p className="shrink-0 text-2xs leading-relaxed text-ink-faint">
                  選ぶと、空の会話の最初の画面にボタンとして出ます。押すとこの本文が入力欄のチップになります。
                </p>
              </>
            )}
            <hr className="shrink-0 border-line" />
            {usage}
          </div>
        </div>
        {note ? <SettingsNoteRow note={note} inset /> : null}
        {builtin ? null : (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line px-4 py-3">
            {prompt ? (
              <button
                type="button"
                onClick={onDelete}
                disabled={saving || deleteBlockedReason !== undefined}
                title={deleteBlockedReason}
                className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-danger/50 px-3 text-xs text-danger-text transition-colors hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-55"
              >
                <TrashIcon />
                削除
              </button>
            ) : null}
            {deleteBlockedReason ? (
              <p className="min-w-0 flex-1 text-2xs leading-relaxed break-words text-ink-faint">
                {deleteBlockedReason}
              </p>
            ) : null}
            <button
              type="submit"
              className="btn-primary ml-auto"
              disabled={saving || error !== undefined}
              // 押せない理由は欄の下ではなく入力の検証で示す (空のまま押したときに何が足りないか読める)
              title={error}
            >
              <CheckIcon />
              保存
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
