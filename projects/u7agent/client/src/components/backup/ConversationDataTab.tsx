import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  conversationExportUrl,
  getConversationExportCheck,
  getConversationResetCheck,
  resetConversations,
  type ConversationExportOptions,
} from "../../api/conversations";
import { useSpace } from "../../SpaceContext";
import {
  CONVERSATION_EXPORT_HEADING,
  CONVERSATION_EXPORT_OPTION_LABELS,
  CONVERSATION_EXPORT_PROJECTS_UNAVAILABLE_HINT,
  CONVERSATION_EXPORT_SUMMARY,
  CONVERSATION_PLAINTEXT_NOTE,
  CONVERSATION_RESET_HEADING,
  CONVERSATION_RESET_KEPT_NOTE,
  CONVERSATION_RESET_SUMMARY,
  DEFAULT_CONVERSATION_EXPORT_OPTIONS,
  canDeleteSpaces,
  canIncludeProjects,
  effectiveExportOptions,
  exportCheckHeadline,
  exportCheckLimitNote,
  exportFailureNote,
  exportScopeOf,
  resetBodyOf,
  type ConversationDataScopeChoice,
} from "../../lib/conversationData";
import {
  createConversationData,
  createConversationDataStore,
  type ConversationDataState,
} from "../../lib/conversationDataFlow";
import { startDownload } from "../../lib/startDownload";
import type { ConversationExportCheck } from "../../types";
import { ConversationResetDialog } from "./ConversationResetDialog";

export type ConversationDataTabProps = {
  singleColumn?: boolean;
  /** 設定ページの aria-live の 1 行 (エクスポートの開始・失敗) */
  onNote: (text: string, error: boolean) => void;
  /** 全削除の直後の取り直し。失敗しても結果ダイアログは残す */
  onConversationsReset: () => Promise<void>;
  /** 結果ダイアログを閉じた後。消えたスペースを選択中だったときの切替をここで行う */
  onConversationsSettled: () => void;
};

type ExportCheckView = { check: ConversationExportCheck } | { error: string } | null;

function ScopeChoice({
  legend,
  name,
  value,
  spaceName,
  disabled,
  onChange,
}: {
  legend: string;
  name: string;
  value: ConversationDataScopeChoice;
  spaceName: string;
  disabled: boolean;
  onChange: (value: ConversationDataScopeChoice) => void;
}) {
  const items: { value: ConversationDataScopeChoice; label: string }[] = [
    { value: "all", label: "すべてのスペース" },
    { value: "space", label: `現在のスペース (${spaceName})` },
  ];
  return (
    <fieldset className="grid gap-1" disabled={disabled}>
      <legend className="text-2xs text-ink-muted">{legend}</legend>
      {items.map((item) => (
        <label key={item.value} className="flex items-center gap-2 text-2xs text-ink-strong singleColumn:min-h-11">
          <input
            type="radio"
            name={name}
            className="accent-focus"
            checked={value === item.value}
            onChange={() => onChange(item.value)}
          />
          <span className="min-w-0 break-words">{item.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

function SectionCard({ tone, heading, children }: { tone: "plain" | "danger"; heading: string; children: ReactNode }) {
  const danger = tone === "danger";
  return (
    <section
      className={`grid gap-2 rounded-lg border p-3 ${danger ? "border-danger/40 bg-danger/5" : "border-line bg-soft"}`}
    >
      <h3
        className={`text-2xs font-semibold tracking-widest uppercase ${danger ? "text-danger-text" : "text-ink-faint"}`}
      >
        {heading}
      </h3>
      {children}
    </section>
  );
}

/** 設定 → バックアップ → 会話。一方向のエクスポートと、会話データの全削除を置く (docs/conversations-data.md) */
export function ConversationDataTab({
  singleColumn = false,
  onNote,
  onConversationsReset,
  onConversationsSettled,
}: ConversationDataTabProps) {
  const space = useSpace();
  const extraSpaces = space.spaces.filter((item) => item.id !== "default").length;
  const [exportScope, setExportScope] = useState<ConversationDataScopeChoice>("all");
  const [options, setOptions] = useState<ConversationExportOptions>(DEFAULT_CONVERSATION_EXPORT_OPTIONS);
  const [exportView, setExportView] = useState<ExportCheckView>(null);
  const [resetScope, setResetScope] = useState<ConversationDataScopeChoice>("space");
  const [deleteSpaces, setDeleteSpaces] = useState(false);

  const handlersRef = useRef({ onNote, onConversationsReset, onConversationsSettled });
  useEffect(() => {
    handlersRef.current = { onNote, onConversationsReset, onConversationsSettled };
  }, [onNote, onConversationsReset, onConversationsSettled]);
  const [store] = useState(() => createConversationDataStore((depsOf) => createConversationData(depsOf)));
  store.update({
    checkExport: getConversationExportCheck,
    exportUrl: conversationExportUrl,
    startDownload,
    checkReset: getConversationResetCheck,
    applyReset: resetConversations,
    afterReset: () => handlersRef.current.onConversationsReset(),
    settle: () => handlersRef.current.onConversationsSettled(),
    note: (text, error) => handlersRef.current.onNote(text, error),
  });
  const data = store.data;
  const state = useSyncExternalStore(data.subscribe, data.state) as ConversationDataState;

  const exportScopeValue = exportScopeOf(exportScope, space.selected.id);
  const scopeKey = exportScopeValue.kind === "all" ? "all" : exportScopeValue.spaceId;
  const projectsAvailable = canIncludeProjects(exportScope, space.selected.id);
  const sentOptions = effectiveExportOptions(options, exportScope, space.selected.id);
  const { attachments, workspaces, projects } = sentOptions;
  useEffect(() => {
    let stale = false;
    setExportView(null);
    void getConversationExportCheck(scopeKey === "all" ? { kind: "all" } : { kind: "space", spaceId: scopeKey }, {
      attachments,
      workspaces,
      projects,
    }).then(
      (check) => {
        if (!stale) setExportView({ check });
      },
      (error: unknown) => {
        if (!stale) setExportView({ error: exportFailureNote(error) });
      },
    );
    return () => {
      stale = true;
    };
  }, [scopeKey, attachments, workspaces, projects]);

  const toggleOption = (key: keyof ConversationExportOptions) =>
    setOptions((previous) => ({ ...previous, [key]: !previous[key] }));
  const resetBody = resetBodyOf(
    resetScope,
    space.selected.id,
    deleteSpaces && canDeleteSpaces(resetScope, space.selected.id, extraSpaces),
  );
  const checking = state.reset.status === "checking";
  const scopeLabelOf = (scope: "all" | "space", spaceId: string | undefined) =>
    scope === "all"
      ? "すべてのスペース"
      : `スペース「${space.spaces.find((item) => item.id === spaceId)?.name ?? "不明"}」`;

  return (
    <>
      <SectionCard tone="plain" heading={CONVERSATION_EXPORT_HEADING}>
        <p className="text-2xs leading-relaxed break-words text-ink-muted">{CONVERSATION_EXPORT_SUMMARY}</p>
        <p className="text-2xs leading-relaxed break-words text-ink-ghost">{CONVERSATION_PLAINTEXT_NOTE}</p>
        <ScopeChoice
          legend="書き出す範囲"
          name="conversation-export-scope"
          value={exportScope}
          spaceName={space.selected.name}
          disabled={state.exporting}
          onChange={setExportScope}
        />
        <fieldset className="grid gap-1" disabled={state.exporting}>
          <legend className="text-2xs text-ink-muted">含めるもの</legend>
          {CONVERSATION_EXPORT_OPTION_LABELS.map((item) => {
            const unavailable = item.key === "projects" && !projectsAvailable;
            return (
              <label
                key={item.key}
                className={`flex items-start gap-2 text-2xs singleColumn:min-h-11 ${unavailable ? "text-ink-faint" : "text-ink-strong"}`}
              >
                <input
                  type="checkbox"
                  className="mt-0.5 accent-focus"
                  checked={sentOptions[item.key]}
                  disabled={unavailable}
                  onChange={() => toggleOption(item.key)}
                />
                <span className="min-w-0 break-words">
                  {item.label}
                  <span className="text-ink-faint">
                    {" "}
                    — {unavailable ? CONVERSATION_EXPORT_PROJECTS_UNAVAILABLE_HINT : item.hint}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
        {exportView === null ? (
          <p className="text-2xs text-ink-faint">見積りを確認しています…</p>
        ) : "error" in exportView ? (
          <p role="alert" className="text-2xs leading-relaxed break-words text-danger-text">
            {exportView.error}
          </p>
        ) : (
          <div className="grid gap-0.5 text-2xs leading-relaxed text-ink-strong">
            <p>{exportCheckHeadline(exportView.check)}</p>
            <p className="text-ink-faint">{exportCheckLimitNote(exportView.check)}</p>
            {exportView.check.unavailable > 0 ? (
              <p className="text-warn-text">
                実行中・圧縮中の会話 {exportView.check.unavailable} 件は直近の確定状態で書き出します。
              </p>
            ) : null}
            {exportView.check.warnings.map((text) => (
              <p key={text} className="break-words text-warn-text">
                {text}
              </p>
            ))}
          </div>
        )}
        <button
          type="button"
          className="btn-primary w-fit singleColumn:min-h-11"
          disabled={state.exporting}
          onClick={() => void data.exportConversations(exportScopeValue, sentOptions)}
        >
          {state.exporting ? "確認しています…" : "エクスポート"}
        </button>
      </SectionCard>

      <SectionCard tone="danger" heading={CONVERSATION_RESET_HEADING}>
        <p className="text-2xs leading-relaxed break-words text-ink-muted">{CONVERSATION_RESET_SUMMARY}</p>
        <p className="text-2xs leading-relaxed break-words text-ink-ghost">{CONVERSATION_RESET_KEPT_NOTE}</p>
        <ScopeChoice
          legend="削除する範囲"
          name="conversation-reset-scope"
          value={resetScope}
          spaceName={space.selected.name}
          disabled={checking}
          onChange={setResetScope}
        />
        {canDeleteSpaces(resetScope, space.selected.id, extraSpaces) ? (
          <label className="flex items-start gap-2 text-2xs text-ink-strong singleColumn:min-h-11">
            <input
              type="checkbox"
              className="mt-0.5 accent-focus"
              checked={deleteSpaces}
              disabled={checking}
              onChange={(event) => setDeleteSpaces(event.currentTarget.checked)}
            />
            <span className="min-w-0 break-words">
              追加スペース自体も削除する
              <span className="text-ink-faint"> — 外すと、スペースは空のまま残ります</span>
            </span>
          </label>
        ) : null}
        <button
          type="button"
          className="btn-danger w-fit singleColumn:min-h-11"
          disabled={checking || state.reset.status !== "idle"}
          onClick={() => void data.openReset(resetBody)}
        >
          {checking ? "確認しています…" : CONVERSATION_RESET_HEADING}
        </button>
      </SectionCard>

      {state.reset.status === "idle" || state.reset.status === "checking" ? null : (
        <ConversationResetDialog
          flow={state.reset}
          scopeLabel={scopeLabelOf(state.reset.body.scope, state.reset.body.spaceId)}
          singleColumn={singleColumn}
          onApply={() => void data.applyReset()}
          onClose={data.closeReset}
        />
      )}
    </>
  );
}
