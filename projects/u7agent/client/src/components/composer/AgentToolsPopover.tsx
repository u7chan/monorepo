import { memo, useCallback, useId, useMemo, useRef, useState, type ComponentProps, type RefObject } from "react";
import { usePopoverShell, type PopoverPlaceInput, type PopoverShell } from "../../hooks/usePopoverShell";
import { cn } from "../../lib/cn";
import { agentToolsView, type AgentToolGroup, type AgentToolsInput } from "../../lib/agentTools";
import { APPLY_LATEST_AGENT_LABEL } from "../../lib/githubPullRequest";
import {
  POPOVER_MARGIN,
  popoverAvailableHeight,
  popoverLeft,
  popoverOpensAbove,
  popoverTop,
  popoverWidth,
} from "../../lib/popoverPlacement";
import { CloseIcon } from "../icons";
import { ModalDialog, type ModalDialogHandle } from "../ModalDialog";
import { ToolIcon } from "../ToolIcon";

const PANEL_WIDTH = 460;
/** 会話を隠しきらない高さ。続きは中でスクロールする */
const PANEL_MAX_HEIGHT = 680;

export type AgentToolsSource = AgentToolsInput & {
  /** 会話の内容か、これから始める会話の内容か */
  title: string;
  agentName: string;
  /** 会話の定義がまだ届いていない */
  loading?: boolean;
  /** 文脈が空の会話へ、今の定義を反映する */
  onApplyLatest?: () => void;
  applyDisabledReason?: string;
};

export type AgentToolsShell = {
  popover: PopoverShell;
  bodyRef: RefObject<HTMLDivElement | null>;
  singleColumn: boolean;
  sheetOpen: boolean;
  closeSheet: () => void;
  /** 面の id を受けて、開くトリガーの配線を返す */
  triggerProps: (panelId: string) => ComponentProps<"button">;
  open: () => void;
};

/** `anchorRef` は、別のポップオーバー (エージェントの選択) が持つトリガーから開くときに渡す */
export function useAgentToolsShell(
  onOpen: (() => void) | undefined,
  {
    singleColumn,
    sheetEnabled,
  }: {
    singleColumn: boolean;
    /** シートを出せるか。チャットが隠れている間と、出すツールが無い間は false */
    sheetEnabled: boolean;
  },
  anchorRef?: RefObject<HTMLElement | null>,
): AgentToolsShell {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const size = useCallback(
    ({ popover, trigger, viewport }: PopoverPlaceInput) => {
      const anchor = (anchorRef?.current ?? trigger)?.getBoundingClientRect();
      if (!anchor) return;
      const above = popoverOpensAbove(anchor, viewport.height);
      popover.style.width = `${popoverWidth(PANEL_WIDTH, viewport.width)}px`;
      popover.style.maxHeight = `${Math.min(PANEL_MAX_HEIGHT, popoverAvailableHeight(anchor, viewport.height, above))}px`;
    },
    [anchorRef],
  );
  const place = useCallback(
    ({ popover, trigger, viewport }: PopoverPlaceInput) => {
      const anchor = (anchorRef?.current ?? trigger)?.getBoundingClientRect();
      if (!anchor) return null;
      const above = popoverOpensAbove(anchor, viewport.height);
      return {
        left: popoverLeft(anchor, popoverWidth(PANEL_WIDTH, viewport.width), viewport.width),
        top: popoverTop(anchor, popover.getBoundingClientRect().height, above, viewport.height),
      };
    },
    [anchorRef],
  );
  const popover = usePopoverShell(place, POPOVER_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close }) => close(),
    size,
    openFocus: () => bodyRef.current,
    onOpenChange: (open) => {
      if (open) onOpen?.();
    },
  });
  const [sheetOpen, setSheetOpen] = useState(false);
  // 残すと、隠れたチャットの modal が遷移先の操作を塞ぎ、条件が戻ったときは操作なしで開く
  if (sheetOpen && !(singleColumn && sheetEnabled)) setSheetOpen(false);
  const openSheet = useCallback(() => {
    if (!sheetEnabled) return;
    setSheetOpen(true);
    onOpen?.();
  }, [onOpen, sheetEnabled]);
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  return {
    popover,
    bodyRef,
    singleColumn,
    sheetOpen,
    closeSheet,
    triggerProps: (panelId) =>
      singleColumn
        ? { ref: popover.triggerProps.ref, "aria-expanded": sheetOpen, onClick: openSheet }
        : {
            ...popover.triggerProps,
            "aria-controls": panelId,
            popoverTarget: panelId,
            popoverTargetAction: "toggle",
          },
    open: singleColumn ? openSheet : popover.open,
  };
}

/** ツールの設定はエージェントの編集画面だけが変える。ここでできるのは、その設定を会話へ反映することだけ */
export function AgentToolsPanel({
  id,
  shell,
  source,
}: {
  id: string;
  shell: AgentToolsShell;
  source: AgentToolsSource;
}) {
  if (!shell.singleColumn) return <AgentToolsPopover id={id} shell={shell} source={source} />;
  return shell.sheetOpen ? <AgentToolsSheet source={source} onClose={shell.closeSheet} /> : null;
}

function AgentToolsPopover({ id, shell, source }: { id: string; shell: AgentToolsShell; source: AgentToolsSource }) {
  const { popover, bodyRef } = shell;
  return (
    <div
      ref={popover.popoverProps.ref}
      {...popover.exitProps}
      // popoverProps の onKeyDown は矢印キーを項目の移動に使う。ここは項目が無く、スクロールに残す
      onKeyDown={popover.containerProps.onKeyDown}
      id={id}
      popover="auto"
      role="dialog"
      aria-label={`${source.title}（${source.agentName}）`}
      className="popover-panel fixed inset-auto m-0 flex-col overflow-hidden rounded-lg border border-line bg-panel text-left shadow-panel open:flex"
    >
      <div ref={bodyRef} tabIndex={-1} className="min-h-0 scrollbar-thin overflow-y-auto p-3 outline-none">
        <p className="m-0 text-xs font-semibold text-ink-strong">{source.title}</p>
        <AgentToolsBody source={source} onBeforeApply={popover.closeBySelection} />
      </div>
    </div>
  );
}

function AgentToolsSheet({ source, onClose }: { source: AgentToolsSource; onClose: () => void }) {
  const handleRef = useRef<ModalDialogHandle | null>(null);
  const requestClose = useCallback(() => handleRef.current?.requestClose(), []);
  return (
    <ModalDialog
      label={`${source.title}（${source.agentName}）`}
      frame="sheet"
      className="flex flex-col"
      handleRef={handleRef}
      onClosed={onClose}
      onBackgroundClick={requestClose}
    >
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line py-2 pr-2 pl-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-ink-strong">{source.title}</h2>
          {source.agentName ? <p className="truncate text-xs text-ink-muted">{source.agentName}</p> : null}
        </div>
        <button
          type="button"
          onClick={requestClose}
          aria-label="閉じる"
          title="閉じる"
          className="btn-quiet size-11 shrink-0 p-0"
        >
          <CloseIcon />
        </button>
      </header>
      <div className="min-h-0 scrollbar-thin overflow-y-auto overscroll-contain px-4 pt-2 pb-4">
        <AgentToolsBody source={source} onBeforeApply={requestClose} />
      </div>
    </ModalDialog>
  );
}

function AgentToolsBody({ source, onBeforeApply }: { source: AgentToolsSource; onBeforeApply: () => void }) {
  const { tools, toolNames, current, githubPublishAvailable, githubPublish, loading, onApplyLatest } = source;
  const applyLatest = useMemo(
    () =>
      onApplyLatest &&
      (() => {
        onBeforeApply();
        onApplyLatest();
      }),
    [onBeforeApply, onApplyLatest],
  );
  if (loading) {
    return <p className="m-0 pt-1 text-2xs text-ink-muted singleColumn:text-xs">読み込んでいます…</p>;
  }
  if (tools.length === 0) {
    return (
      <p className="m-0 pt-1 text-2xs text-warn-text singleColumn:text-xs">ツールの一覧を取得できませんでした。</p>
    );
  }
  return (
    <AgentTools
      tools={tools}
      toolNames={toolNames}
      current={current}
      githubPublishAvailable={githubPublishAvailable}
      githubPublish={githubPublish}
      onApplyLatest={applyLatest}
      applyDisabledReason={source.applyDisabledReason}
    />
  );
}

// 入力のたびに親が描画される。閉じている間も DOM に残る面なので、中身が同じなら作り直さない
const AgentTools = memo(function AgentTools({
  onApplyLatest,
  applyDisabledReason,
  ...input
}: AgentToolsInput & Pick<AgentToolsSource, "onApplyLatest" | "applyDisabledReason">) {
  const reasonId = useId();
  const view = agentToolsView(input);
  return (
    <div className="grid gap-2.5 text-2xs leading-4 text-ink-muted singleColumn:text-xs singleColumn:leading-5">
      <p className="m-0">{view.allowance}</p>
      {view.agentMissing ? <p className="m-0 text-warn-text">このエージェントは今の一覧にありません</p> : null}
      {view.changedCount > 0 ? (
        <div className="grid justify-items-start gap-1.5">
          <p className="m-0 text-warn-text">この会話に反映していない設定が {view.changedCount} 件あります</p>
          {onApplyLatest ? (
            <>
              <button
                type="button"
                className="btn-quiet text-xs singleColumn:min-h-11"
                disabled={applyDisabledReason !== undefined}
                aria-describedby={applyDisabledReason ? reasonId : undefined}
                onClick={onApplyLatest}
              >
                {APPLY_LATEST_AGENT_LABEL}
              </button>
              {applyDisabledReason ? (
                <p id={reasonId} className="m-0 text-warn-text">
                  {applyDisabledReason}
                </p>
              ) : null}
            </>
          ) : (
            <p className="m-0">コンテキストをクリアすると反映されます</p>
          )}
        </div>
      ) : null}
      {view.groups.map((group) => (
        <ToolRows key={group.label} {...group} />
      ))}
      {view.missing.length > 0 ? (
        <p className="m-0 break-words">今の一覧にないツール: {view.missing.join("、")}</p>
      ) : null}
      <p className="m-0 border-t border-line/60 pt-2 text-ink-faint">
        アプリの設定を変えた直後は、実際とずれることがあります
      </p>
    </div>
  );
});

function ToolRows({ label, usableCount, rows }: AgentToolGroup) {
  return (
    <section aria-label={label} className="grid gap-1.5 border-t border-line/60 pt-2.5">
      <div className="flex items-baseline gap-2 singleColumn:sticky singleColumn:top-0 singleColumn:bg-panel singleColumn:py-1.5">
        <h3 className="m-0 text-2xs font-semibold text-ink-soft singleColumn:text-xs">{label}</h3>
        <span>
          使える {usableCount} / 全 {rows.length}
        </span>
      </div>
      <ul className="m-0 grid list-none gap-1.5 p-0">
        {rows.map((row) => (
          <li key={row.name} className="flex min-w-0 items-start gap-2">
            <span className="flex h-4 shrink-0 items-center singleColumn:h-5">
              <ToolIcon name={row.name} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                <span className={cn("font-mono break-all", row.usable ? "text-ink" : "text-ink-muted")}>
                  {row.name}
                </span>
                {row.usable ? null : (
                  <span className="shrink-0 rounded border border-line px-1.5 text-2xs leading-4">使えない</span>
                )}
                {row.change ? <ChangeBadge change={row.change} /> : null}
              </span>
              <span className="block">{row.description}</span>
              {row.note ? <span className="block text-warn-text">{row.note}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 色だけに頼らず、今の設定がどちらかを文字で示す */
function ChangeBadge({ change }: { change: "on" | "off" }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded border px-1.5 text-2xs leading-4",
        change === "on" ? "border-accent/50 bg-accent-wash text-accent-text" : "border-warn/50 text-warn-text",
      )}
    >
      {change === "on" ? "今はオン" : "今はオフ"}
    </span>
  );
}
