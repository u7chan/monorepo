import type { AgentDef, SessionSummary } from "../../types";
import { SessionRow } from "./SessionRow";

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

  return <div className="grid gap-0.5">{sessions.map(renderRow)}</div>;
}
