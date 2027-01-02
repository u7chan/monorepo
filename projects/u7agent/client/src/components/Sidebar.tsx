import { useState } from "react";
import type { Space } from "server";
import type { SidebarResize } from "../hooks/useSidebarWidth";
import type { U7Agent } from "../hooks/useU7Agent";
import { cn } from "../lib/cn";
import { type SettingsSection, type SidebarMode } from "../lib/settingsNav";
import { sortSessions, splitByPinned } from "../lib/sessionList";
import { SIDEBAR_TABS, sidebarTabStore, type SidebarTab } from "../lib/sidebarTab";
import { CloseIcon, GearIcon, PlusIcon } from "./icons";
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

const TAB_LABEL: Record<SidebarTab, string> = { chats: "Chats", pinned: "Pinned" };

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
  const [tab, setTab] = useState<SidebarTab>(() => sidebarTabStore.read());
  const { pinned, rest } = splitByPinned(sortSessions(sessions));
  const visible = tab === "pinned" ? pinned : rest;
  const chatsEmptyText = pinned.length > 0 ? "ピン留め以外の会話はありません" : "会話はまだありません";
  const emptyText = tab === "pinned" ? "ピン留めした会話はありません" : chatsEmptyText;

  // 書き込みは Effect ではなくクリック時に済ませる
  const selectTab = (next: SidebarTab) => {
    setTab(next);
    sidebarTabStore.write(next);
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
            className="grid size-8 shrink-0 place-items-center rounded-lg text-ink-soft transition-colors hover:bg-hover hover:text-ink"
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
            className="flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-accent-wash text-xs font-semibold text-accent-text transition-colors hover:bg-accent/20"
          >
            {/* 文字の「＋」は端末のフォントで字形と大きさが変わるため、他の追加ボタンと同じ PlusIcon で描く */}
            <PlusIcon />
            <span>新しい会話</span>
          </button>

          {/* 一覧のスクロール領域の外に置く (スクロールしても入口は動かない) */}
          {activity ? <ActivityEntry {...activity} /> : null}

          {/* 下限を切ると低い画面で一覧が 0px に潰れるため、足りない分は <aside> 自身のスクロールに逃がす */}
          <div className="flex min-h-40 flex-1 flex-col gap-1.5">
            <div role="tablist" aria-label="会話の一覧" className="flex shrink-0 border-b border-line">
              {SIDEBAR_TABS.map((item) => (
                <button
                  key={item}
                  id={`sidebar-tab-${item}`}
                  type="button"
                  role="tab"
                  aria-selected={tab === item}
                  aria-controls="sidebar-sessions"
                  onClick={() => selectTab(item)}
                  className={cn(
                    "tab-item flex min-w-0 flex-1 items-center justify-center gap-1.5 singleColumn:min-h-11",
                    tab === item && "tab-item-active",
                  )}
                >
                  {TAB_LABEL[item]}
                  {item === "pinned" && pinned.length > 0 ? (
                    <span className="text-3xs text-ink-faint tabular-nums">{pinned.length}</span>
                  ) : null}
                </button>
              ))}
            </div>
            {/* key でタブごとに作り直し、前のタブのスクロール位置を持ち越さない。pr-2 は overlay scrollbar の
                サム避けで、ガターを取らない環境 (iOS / Android / macOS) でもサムを行に重ねない */}
            <div
              key={tab}
              id="sidebar-sessions"
              role="tabpanel"
              aria-labelledby={`sidebar-tab-${tab}`}
              className="sidebar-sessions scrollbar-stable min-h-0 flex-1 scrollbar-thin overflow-y-auto pr-2"
            >
              {visible.length === 0 ? (
                <div className="rounded-lg px-1 py-1 text-1xs text-ink-faint">{emptyText}</div>
              ) : (
                <SessionList
                  sessions={visible}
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
