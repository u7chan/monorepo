import { useState } from "react";
import type { Space } from "server";
import type { SidebarResize } from "../hooks/useSidebarWidth";
import type { U7Agent } from "../hooks/useU7Agent";
import { cn } from "../lib/cn";
import { type SettingsSection, type SidebarMode } from "../lib/settingsNav";
import { sortSessions } from "../lib/sessionList";
import { sidebarSectionsStore, type SidebarSectionId } from "../lib/sidebarSections";
import { CloseIcon, DisclosureChevronIcon, GearIcon, PlusIcon } from "./icons";
import { ActivityEntry, type ActivityEntryProps } from "./ActivityEntry";
import { MenuItem } from "./MenuItem";
import { SessionList } from "./sidebar/SessionList";
import { SidebarResizeHandle } from "./sidebar/SidebarResizeHandle";
import { SettingsNav } from "./sidebar/SettingsNav";
import { SidebarBrand } from "./sidebar/SidebarBrand";
import { SpaceSwitcher } from "./sidebar/SpaceSwitcher";

export type SidebarProps = Omit<
  Pick<
    U7Agent,
    | "sessions"
    | "sessionId"
    | "agents"
    | "newChat"
    | "selectSession"
    | "renameSession"
    | "handoffSession"
    | "forkSession"
    | "clearHistory"
    | "deleteSession"
    | "togglePinned"
  >,
  | "newChat"
  | "selectSession"
  | "renameSession"
  | "handoffSession"
  | "forkSession"
  | "clearHistory"
  | "deleteSession"
  | "togglePinned"
> & {
  /** 先頭の切替に出す会話スペースの一覧と、選択中の id */
  spaces: readonly Space[];
  spaceId: string;
  onSelectSpace: (spaceId: string) => void;
  pinError?: string;
  /** BFF が返すデプロイ済みビルドの識別子 (health の `versions.commitHash`)。ローカル開発では未設定 */
  commitHash?: string;
  mode: SidebarMode;
  onSelectMode: (mode: SidebarMode) => void;
  activeSettingsSection: SettingsSection;
  /** 直近の通知の送信が失敗しているか (設定ナビの ⚠)。設定ページを開いていなくても要る */
  notificationsFailed: boolean;
  newChat: (agentId?: string) => void;
  selectSession: (sessionId: string) => void;
  renameSession: (sessionId: string) => void;
  handoffSession: (sessionId: string) => void;
  forkSession: (sessionId: string) => void;
  /** 会話履歴のクリア。未指定の呼び出し側は行メニューに項目を出さない */
  clearHistory?: (sessionId: string) => void;
  deleteSession: (sessionId: string) => void;
  togglePinned: (sessionId: string) => void;
  /** AI要約の状態 / 再要約を開く。未指定の呼び出し側は行メニューに項目を出さない */
  onOpenTitleSummary?: (sessionId: string) => void;
  /** 会話の分析を開く。未指定の呼び出し側は行メニューに項目を出さない */
  onOpenAnalytics?: (sessionId: string) => void;
  /** 会話のエクスポートを開く。未指定の呼び出し側は行メニューに項目を出さない */
  onExportSession?: (sessionId: string) => void;
  /** 実行状況 (全スペース横断) の入口。nav モードで「新しい会話」の直下に置く */
  activity?: ActivityEntryProps;
  onOpenSettingsSection: (section: SettingsSection) => void;
  /** sheet variant のときだけ使う (モバイルのドロワーを閉じる) */
  onClose?: () => void;
  variant?: "sidebar" | "sheet";
  /** 幅の操作。docked の面だけが受け取り、overlay のドロワー (sheet) には渡さない */
  resize?: SidebarResize;
};

export function Sidebar({
  mode,
  onSelectMode,
  activeSettingsSection,
  notificationsFailed,
  activity,
  onOpenSettingsSection,
  onOpenTitleSummary,
  onOpenAnalytics,
  onExportSession,
  onClose,
  variant = "sidebar",
  resize,
  spaces,
  spaceId,
  onSelectSpace,
  pinError,
  commitHash,
  ...props
}: SidebarProps) {
  const sheet = variant === "sheet";
  const {
    sessions,
    sessionId,
    agents,
    newChat,
    selectSession,
    renameSession,
    handoffSession,
    forkSession,
    clearHistory,
    deleteSession,
    togglePinned,
  } = props;
  const [expandedSections, setExpandedSections] = useState<SidebarSectionId[]>(() => sidebarSectionsStore.read());
  const sorted = sortSessions(sessions);

  const chatsOpen = expandedSections.includes("unassigned");

  // 書き込みは Effect ではなくクリック時に済ませる
  const toggleChats = () => {
    const next: SidebarSectionId[] = chatsOpen ? [] : ["unassigned"];
    setExpandedSections(next);
    sidebarSectionsStore.write(next);
  };

  return (
    <aside
      // docked と sheet は App が排他で描く (同時に立たない)。data-nav-root は NavSheet の focus 復帰が
      // docked 側を選ぶための印で、開閉 state を mount 時に読むこの形は排他が前提 (崩れると片側に反映されない)
      data-nav-root={sheet ? "sheet" : "docked"}
      className={cn(
        // relative は幅のハンドル (absolute inset-y-0 right-0) の基準。docked は <aside> 自身が
        // スクロールしない (一覧が flex-1 で吸収する) ので、ハンドルがスクロールで動くことはない
        "relative flex h-full min-h-0 flex-col gap-3.5 bg-panel",
        // 高さが足りない singleColumn でも全項目へ到達できるよう、drawer 全体も 1 つのスクロール領域にする
        "scrollbar-thin overflow-y-auto",
        // docked は一覧が flex-1 で高さを吸収するので、<aside> 自身のガターは実際にスクロールする sheet だけに確保する
        sheet ? "scrollbar-stable px-3 py-4" : "px-safe-3 py-safe-4",
        sheet ? null : "border-r border-line",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {/* 設定は全スペースで共通なので、settings モードでは切替を出さない */}
        {mode === "settings" ? (
          <div className="flex min-h-11 min-w-0 flex-1 items-center px-1.5">
            <SidebarBrand />
          </div>
        ) : (
          <SpaceSwitcher
            spaces={spaces}
            selectedId={spaceId}
            onSelect={onSelectSpace}
            onManage={() => onOpenSettingsSection("spaces")}
          />
        )}
        {sheet && onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="ナビゲーションを閉じる"
            className="grid size-8 shrink-0 place-items-center rounded-lg border border-line text-ink-soft transition-colors hover:border-accent/50 hover:text-accent-text"
          >
            <CloseIcon />
          </button>
        ) : null}
      </div>

      {mode === "settings" ? (
        <SettingsNav
          activeSettingsSection={activeSettingsSection}
          notificationsFailed={notificationsFailed}
          onSelectMode={onSelectMode}
          onOpenSettingsSection={onOpenSettingsSection}
        />
      ) : (
        <>
          <button
            type="button"
            onClick={() => newChat()}
            className="flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-raised text-xs font-medium text-ink transition-colors hover:border-accent/50 hover:text-accent-text"
          >
            {/* 文字の「＋」は端末のフォントで字形と大きさが変わるため、他の追加ボタンと同じ PlusIcon で描く */}
            <span className="text-accent-text">
              <PlusIcon />
            </span>
            <span>新しい会話</span>
          </button>

          {/* 一覧のスクロール領域の外に置く (Chats を畳んでも入口は動かない) */}
          {activity ? <ActivityEntry {...activity} /> : null}

          {/* pr-2 は overlay scrollbar のサム避け。ガターが確保されない環境 (iOS / Android / macOS) では
              scrollbar-gutter が幅を取らず、2px だとサムが行の右端に重なる。::-webkit-scrollbar と同じ 8px */}
          <div className="scrollbar-stable grid min-h-0 flex-1 scroll-pt-8.5 scrollbar-thin content-start gap-4 overflow-y-auto pr-2">
            <section className="grid min-w-0">
              <div className="sticky top-0 z-10 flex min-w-0 items-center bg-panel">
                <button
                  type="button"
                  aria-expanded={chatsOpen}
                  aria-controls="sidebar-unassigned-content"
                  onClick={toggleChats}
                  className="sidebar-category-toggle flex min-h-8.5 min-w-0 shrink-0 grow basis-auto items-center gap-2 rounded-md px-2.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-focus focus-visible:ring-inset"
                >
                  <DisclosureChevronIcon />
                  <span className="shrink-0 text-2xs font-semibold tracking-widest text-ink-faint uppercase">
                    Chats
                  </span>
                </button>
              </div>
              <div id="sidebar-unassigned-content" className="tree-fold" data-open={chatsOpen} inert={!chatsOpen}>
                <div>
                  <div className="sidebar-category-content mt-2 grid gap-2">
                    {sorted.length === 0 ? (
                      <div className="rounded-lg px-1 py-1 text-1xs text-ink-faint">会話はまだありません</div>
                    ) : (
                      <SessionList
                        sessions={sorted}
                        agents={agents}
                        sessionId={sessionId}
                        onSelect={selectSession}
                        onRename={renameSession}
                        onDelete={deleteSession}
                        onTogglePin={togglePinned}
                        onHandoff={handoffSession}
                        onFork={forkSession}
                        {...(onExportSession ? { onExport: onExportSession } : {})}
                        {...(clearHistory ? { onClearHistory: clearHistory } : {})}
                        {...(onOpenTitleSummary ? { onOpenTitleSummary } : {})}
                        {...(onOpenAnalytics ? { onOpenAnalytics } : {})}
                      />
                    )}
                  </div>
                </div>
              </div>
            </section>
          </div>
        </>
      )}

      <div className="mt-auto grid gap-2">
        {pinError ? (
          <p
            role="alert"
            className="rounded-lg border border-danger/40 bg-raised px-2.5 py-2 text-2xs leading-relaxed text-danger-text"
          >
            {pinError}
          </p>
        ) : null}
        <div className="text-2xs leading-relaxed text-ink-ghost">
          {/* どのイメージが動いているかを 1 クリックも挟まず読めるようにする (設定 → ランタイム と同じ値) */}
          {commitHash ? <div className="font-mono">ビルド {commitHash}</div> : null}
        </div>
        {mode === "nav" ? (
          <MenuItem variant="nav" icon={<GearIcon />} label="設定" onClick={() => onSelectMode("settings")} />
        ) : null}
      </div>

      {resize ? <SidebarResizeHandle {...resize} /> : null}
    </aside>
  );
}
