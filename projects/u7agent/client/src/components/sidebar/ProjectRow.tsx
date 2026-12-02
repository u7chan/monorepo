import { projectRowActions, type ProjectRowKind } from "../../lib/sidebarRowMenu";
import type { AgentDef, Project, SessionSummary } from "../../types";
import { FolderIcon } from "../icons";
import { RowMenu } from "../RowMenu";
import { SessionList } from "./SessionList";

export function ProjectRow({
  project,
  sessions,
  agents,
  sessionId,
  open,
  onToggle,
  onNewChat,
  onDelete,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onTogglePinnedSession,
  onHandoffSession,
  onForkSession,
  onExportSession,
  onClearHistorySession,
  onOpenTitleSummary,
}: {
  project: Project;
  sessions: SessionSummary[];
  agents: AgentDef[];
  sessionId: string;
  open: boolean;
  onToggle: () => void;
  onNewChat: () => void;
  onDelete: () => void;
  onSelectSession: (sessionId: string) => void;
  onRenameSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onTogglePinnedSession: (sessionId: string) => void;
  /** プロジェクト所属の会話も引き継げる (同じスペースへの交代だけ) ため、一覧へ渡す */
  onHandoffSession: (sessionId: string) => void;
  /** 会話の分岐。未指定の呼び出し側は行メニューに項目を出さない */
  onForkSession?: (sessionId: string) => void;
  /** 会話のエクスポート。未指定の呼び出し側は行メニューに項目を出さない */
  onExportSession?: (sessionId: string) => void;
  /** 会話履歴のクリア。未指定の呼び出し側は行メニューに項目を出さない */
  onClearHistorySession?: (sessionId: string) => void;
  onOpenTitleSummary?: (sessionId: string) => void;
}) {
  // kind から行の props を引く表。actions と同じ種別に狭め、表の無い kind を型で検出する
  const handlers: Record<ProjectRowKind, () => void> = { "new-chat": onNewChat, delete: onDelete };

  return (
    <div>
      {/* 行のクリックは折りたたみのトグル。選択ハイライトは持たず (作成先は ⋯ の「このプロジェクトに新しい会話」と
          追加の成功後が明示する)、開いているセッションの行だけを強調する */}
      <div className="group flex min-h-10.5 items-center gap-1 rounded-lg border border-transparent pr-1.5 transition-colors hover:bg-hover singleColumn:min-h-11">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left"
        >
          <span className="shrink-0 text-ink-faint">
            <FolderIcon open={open} />
          </span>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <strong className="truncate text-xs text-ink">{project.name}</strong>
            <small className="truncate text-2xs text-ink-muted">{project.cwd}</small>
          </span>
        </button>
        <RowMenu name={project.name} actions={projectRowActions()} onSelect={(kind) => handlers[kind]()} />
      </div>
      {/* 開閉は高さの遷移で見せる (.tree-fold)。入れ物は開く前から置くので初めて開くプロジェクトも 0fr から
          伸び、行の間隔も遷移の内側に置く (外側の gap は畳んだ入れ物にも空く)。閉じている間は inert */}
      <div className="tree-fold ml-3" data-open={open} inert={!open}>
        <div>
          <div className="project-fold-rows mt-1 grid gap-1 border-l border-line pl-1.5">
            {sessions.length === 0 ? (
              <div className="py-1 pl-0.5 text-1xs text-ink-faint">セッションはありません</div>
            ) : (
              <SessionList
                sessions={sessions}
                agents={agents}
                sessionId={sessionId}
                onSelect={onSelectSession}
                onRename={onRenameSession}
                onDelete={onDeleteSession}
                onTogglePin={onTogglePinnedSession}
                onHandoff={onHandoffSession}
                {...(onForkSession ? { onFork: onForkSession } : {})}
                {...(onExportSession ? { onExport: onExportSession } : {})}
                {...(onClearHistorySession ? { onClearHistory: onClearHistorySession } : {})}
                {...(onOpenTitleSummary ? { onOpenTitleSummary } : {})}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
