import { splitByPinned } from "../../lib/sessionList";
import type { AgentDef, SessionSummary } from "../../types";
import { SessionRow } from "./SessionRow";

/**
 * サイドバーのセッション行の一覧。並び順はピン留めが先なので、
 * ピン留めのかたまりを小見出しと区切り線で他と分ける (行のピンのアイコンだけでは境目が読めない)。
 */
export function SessionList({
  sessions,
  agents,
  sessionId,
  onSelect,
  onRename,
  onDelete,
  onTogglePin,
  onHandoff,
  onFork,
  onExport,
  onClearHistory,
  onOpenTitleSummary,
  onOpenAnalytics,
}: {
  sessions: SessionSummary[];
  agents: AgentDef[];
  sessionId: string;
  onSelect: (sessionId: string) => void;
  onRename: (sessionId: string) => void;
  onDelete: (sessionId: string) => void;
  onTogglePin: (sessionId: string) => void;
  /** 会話の引き継ぎ。未指定の一覧は項目を出さない */
  onHandoff?: (sessionId: string) => void;
  /** 会話の分岐。未指定の一覧は項目を出さない */
  onFork?: (sessionId: string) => void;
  /** 会話のエクスポート。未指定の一覧は項目を出さない */
  onExport?: (sessionId: string) => void;
  /** 会話履歴のクリア。未指定の一覧は項目を出さない */
  onClearHistory?: (sessionId: string) => void;
  /** AI要約のダイアログ。未指定の呼び出し側は行メニューに項目を出さない */
  onOpenTitleSummary?: (sessionId: string) => void;
  /** 会話の分析。未指定の一覧は項目を出さない */
  onOpenAnalytics?: (sessionId: string) => void;
}) {
  const { pinned, rest } = splitByPinned(sessions);

  const renderRow = (item: SessionSummary) => (
    <SessionRow
      key={item.sessionId}
      item={item}
      agents={agents}
      active={item.sessionId === sessionId}
      onSelect={() => onSelect(item.sessionId)}
      onRename={() => onRename(item.sessionId)}
      onDelete={() => onDelete(item.sessionId)}
      onTogglePin={() => onTogglePin(item.sessionId)}
      {...(onHandoff ? { onHandoff: () => onHandoff(item.sessionId) } : {})}
      {...(onFork ? { onFork: () => onFork(item.sessionId) } : {})}
      {...(onExport ? { onExport: () => onExport(item.sessionId) } : {})}
      {...(onClearHistory ? { onClearHistory: () => onClearHistory(item.sessionId) } : {})}
      {...(onOpenTitleSummary ? { onOpenTitleSummary: () => onOpenTitleSummary(item.sessionId) } : {})}
      {...(onOpenAnalytics ? { onOpenAnalytics: () => onOpenAnalytics(item.sessionId) } : {})}
    />
  );

  return (
    <div className="grid gap-1">
      {/* 見出しは装飾。ピン留め中かどうかは行の読み上げ名 (role="img" の「ピン留め中」) が伝える */}
      {pinned.length > 0 ? (
        <div
          className="mt-0.5 flex items-center gap-1.5 px-1.5 text-3xs font-semibold tracking-label text-ink-faint uppercase"
          aria-hidden
        >
          ピン留め
        </div>
      ) : null}
      {pinned.map(renderRow)}
      {pinned.length > 0 && rest.length > 0 ? <div className="my-0.5 border-t border-line" aria-hidden /> : null}
      {rest.map(renderRow)}
    </div>
  );
}
