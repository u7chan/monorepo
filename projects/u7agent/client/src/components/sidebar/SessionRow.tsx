import { agentIconOf } from "../../lib/agentIcon";
import { cn } from "../../lib/cn";
import { sessionExportBlockedReason } from "../../lib/conversationData";
import { messageTimeLabel } from "../../lib/messageTime";
import { forkBlockedReason } from "../../lib/sessionFork";
import { handoffBlockedReason } from "../../lib/sessionHandoff";
import { historyClearBlockedReason } from "../../lib/sessionHistoryClear";
import { sessionRowActions, type SessionRowKind } from "../../lib/sidebarRowMenu";
import { sidebarStatus, type SidebarStatus } from "../../lib/sidebarStatus";
import type { AgentDef, SessionSummary } from "../../types";
import { AgentIcon } from "../AgentIcon";
import { BellIcon, GitBranchIcon, PinIcon } from "../icons";
import { RowMenu } from "../RowMenu";

const DOT_TONE: Record<SidebarStatus["tone"], string> = {
  live: cn("dot-accent dot-pulse"),
  // 回答待ちは「サーバーが作業している」のではなく「利用者を待っている」ので、静止の warn で示す
  waiting: cn("dot-warn"),
  idle: cn("dot-idle"),
};

/** バッジの色は serve-badge-* に倣う。上下の余白を持たず、2 行目の高さと折り返しを変えない */
const LABEL_TONE: Record<SidebarStatus["tone"], string> = {
  live: cn("border-accent/40 bg-accent/10 text-accent-text"),
  // 11px の文字なので、面の warn ではなく 4.5:1 を満たす文字用のトークンを使う
  waiting: cn("border-warn/40 bg-warn/10 text-warn-text"),
  idle: "",
};

/** 行の選択と ⋯ の操作は別の button にする (入れ子の interactive control を作らない) */
export function SessionRow({
  item,
  agents,
  active,
  onSelect,
  onRename,
  onDelete,
  onTogglePin,
  onHandoff,
  onFork,
  onExport,
  onClearHistory,
  onOpenTitleSummary,
}: {
  item: SessionSummary;
  /** アイコンはカタログから live 解決する (定義を編集すると既存セッションの表示も変わる) */
  agents: AgentDef[];
  active: boolean;
  onSelect: () => void;
  onRename: () => void;
  onDelete: () => void;
  onTogglePin: () => void;
  /** 未指定の呼び出し側には引き継ぎの項目を出さない (操作の受け取りと表示を揃える) */
  onHandoff?: () => void;
  /** 分岐。未指定の呼び出し側には項目を出さない (引き継ぎと同じ扱い) */
  onFork?: () => void;
  /** 会話のエクスポート。未指定の呼び出し側には項目を出さない */
  onExport?: () => void;
  /** 履歴のクリア。未指定の呼び出し側には項目を出さない */
  onClearHistory?: () => void;
  /** AI要約のダイアログ。未指定の呼び出し側には項目を出さない */
  onOpenTitleSummary?: () => void;
}) {
  const status = sidebarStatus(item.status, item.awaitingAnswer === true);
  const time = messageTimeLabel(item.lastUsedAt);
  // kind から行の props を引く表。actions と同じ種別に狭め、表の無い kind を型で検出する
  const handlers: Record<SessionRowKind, (() => void) | undefined> = {
    pin: onTogglePin,
    rename: onRename,
    "title-summary": onOpenTitleSummary,
    handoff: onHandoff,
    fork: onFork,
    export: onExport,
    "clear-history": onClearHistory,
    delete: onDelete,
  };

  return (
    <div className="grid">
      <div
        className={cn(
          "group flex min-h-10.5 items-center gap-1 rounded-lg border pr-1.5 transition-colors singleColumn:min-h-11",
          active ? "border-accent/35 bg-accent-wash" : "border-transparent bg-soft hover:bg-hover",
        )}
      >
        <button
          type="button"
          onClick={onSelect}
          aria-current={active ? "true" : undefined}
          className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2 text-left"
        >
          {/* 圧縮も「サーバーが動いている」ので実行中と同じ点で示す (区別はラベルが担う) */}
          <span className={cn("dot", DOT_TONE[status.tone])} aria-hidden />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 items-center gap-1">
              {item.pinned ? (
                <span role="img" aria-label="ピン留め中" title="ピン留め中" className="shrink-0 text-accent-text">
                  <PinIcon small />
                </span>
              ) : null}
              <strong className="truncate text-xs text-ink">{item.title || "無題のセッション"}</strong>
              {/* 分岐はタイトルを継承するため、一覧でも親と子を見分けられるようにする (行き来はチャット上部の
                  リンクが担う。ここは「分岐した会話」であることだけを示す) */}
              {item.parentSessionId ? (
                <span role="img" aria-label="分岐した会話" title="分岐した会話" className="shrink-0 text-ink-faint">
                  <GitBranchIcon />
                </span>
              ) : null}
            </span>
            {/* 選択行は accent-wash を重ねた面になるため、10px のメタは ink-soft まで上げる
                (非選択の ink-muted はそのままにし、一覧の情報階層を変えない) */}
            <small
              className={cn("flex min-w-0 items-center gap-1 text-2xs", active ? "text-ink-soft" : "text-ink-muted")}
            >
              {/* 日時を truncate の外に置く (長いエージェント名で切れるのは名前だけにする) */}
              {time ? <span className="shrink-0 tabular-nums">{time}</span> : null}
              {time && item.agentName ? <span>·</span> : null}
              {item.agentName ? <AgentIcon icon={agentIconOf(agents, item.agentId)} variant="inline" /> : null}
              <span className="min-w-0 flex-1 truncate">{item.agentName}</span>
              {/* 状態ラベルは truncate の外に置く (長いエージェント名でも切れない)。
                  ラベルは button 内の可視テキストなので、読み上げ名にはそのまま入る */}
              {status.label ? (
                <span className="relative inline-flex shrink-0">
                  <span
                    className={cn("rounded-full border px-1.5 leading-none whitespace-nowrap", LABEL_TONE[status.tone])}
                    title={status.label}
                  >
                    {status.label}
                  </span>
                  {status.label === "実行中" ? (
                    <svg className="session-status-orbit" aria-hidden="true" focusable="false">
                      <rect
                        className="session-status-orbit-tail"
                        width="100%"
                        height="100%"
                        rx="999"
                        pathLength="100"
                      />
                      <rect className="session-status-orbit-mid" width="100%" height="100%" rx="999" pathLength="100" />
                      <rect
                        className="session-status-orbit-head"
                        width="100%"
                        height="100%"
                        rx="999"
                        pathLength="100"
                      />
                    </svg>
                  ) : null}
                </span>
              ) : null}
            </small>
          </span>
        </button>
        {/* 通知が On の会話だけ鳴っているベルを出す (Off は印を出さず、一覧が記号で埋まらないようにする) */}
        {item.notify ? (
          <span role="img" aria-label="通知オン" title="通知オン" className="shrink-0 text-accent-text">
            <BellIcon ringing />
          </span>
        ) : null}
        <RowMenu
          name={item.title || "無題のセッション"}
          // 引き継ぎは受取りがある行に出し、実行中・圧縮中・片付け中は無効にして理由を説明行へ出す
          actions={sessionRowActions({
            pinned: item.pinned === true,
            canHandoff: onHandoff !== undefined,
            ...(onHandoff === undefined ? {} : { handoffBlockedReason: handoffBlockedReason(item) }),
            canFork: onFork !== undefined,
            ...(onFork === undefined ? {} : { forkBlockedReason: forkBlockedReason(item) }),
            canExport: onExport !== undefined,
            ...(onExport === undefined ? {} : { exportBlockedReason: sessionExportBlockedReason(item) }),
            canClearHistory: onClearHistory !== undefined,
            ...(onClearHistory === undefined ? {} : { clearHistoryBlockedReason: historyClearBlockedReason(item) }),
            ...(item.titleSummary ? { titleSummary: item.titleSummary } : {}),
            canTitleSummary: onOpenTitleSummary !== undefined,
          })}
          onSelect={(kind) => handlers[kind]?.()}
        />
      </div>
    </div>
  );
}
