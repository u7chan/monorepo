import { memo, useCallback, useId, useMemo, useRef, type RefObject } from "react";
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

export type AgentToolsShell = PopoverShell & { bodyRef: RefObject<HTMLDivElement | null> };

/** `anchorRef` は、別のポップオーバー (エージェントの選択) が持つトリガーから開くときに渡す */
export function useAgentToolsShell(
  onOpen: (() => void) | undefined,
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
  const shell = usePopoverShell(place, POPOVER_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close }) => close(),
    size,
    openFocus: () => bodyRef.current,
    onOpenChange: (open) => {
      if (open) onOpen?.();
    },
  });
  return { ...shell, bodyRef };
}

/** ツールの設定はエージェントの編集画面だけが変える。ここでできるのは、その設定を会話へ反映することだけ */
export function AgentToolsPopover({
  id,
  shell,
  source,
}: {
  id: string;
  shell: AgentToolsShell;
  source: AgentToolsSource;
}) {
  const { tools, toolNames, current, githubPublishAvailable, githubPublish, title, agentName, loading, onApplyLatest } =
    source;
  const { closeBySelection } = shell;
  const applyLatest = useMemo(
    () =>
      onApplyLatest &&
      (() => {
        closeBySelection();
        onApplyLatest();
      }),
    [closeBySelection, onApplyLatest],
  );
  return (
    <div
      ref={shell.popoverProps.ref}
      {...shell.exitProps}
      // popoverProps の onKeyDown は矢印キーを項目の移動に使う。ここは項目が無く、スクロールに残す
      onKeyDown={shell.containerProps.onKeyDown}
      id={id}
      popover="auto"
      role="dialog"
      aria-label={`${title}（${agentName}）`}
      className="popover-panel fixed inset-auto m-0 flex-col overflow-hidden rounded-lg border border-line bg-panel text-left shadow-panel open:flex"
    >
      <div ref={shell.bodyRef} tabIndex={-1} className="min-h-0 scrollbar-thin overflow-y-auto p-3 outline-none">
        <p className="m-0 text-xs font-semibold text-ink-strong singleColumn:text-sm">{title}</p>
        {loading ? (
          <p className="m-0 pt-1 text-2xs text-ink-muted singleColumn:text-xs">読み込んでいます…</p>
        ) : tools.length === 0 ? (
          <p className="m-0 pt-1 text-2xs text-warn-text singleColumn:text-xs">ツールの一覧を取得できませんでした。</p>
        ) : (
          <AgentTools
            tools={tools}
            toolNames={toolNames}
            current={current}
            githubPublishAvailable={githubPublishAvailable}
            githubPublish={githubPublish}
            onApplyLatest={applyLatest}
            applyDisabledReason={source.applyDisabledReason}
          />
        )}
      </div>
    </div>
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
                className="btn-quiet text-xs"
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
      <div className="flex items-baseline gap-2">
        <h3 className="m-0 text-2xs font-semibold text-ink-soft singleColumn:text-xs">{label}</h3>
        <span>
          使える {usableCount} / 全 {rows.length}
        </span>
      </div>
      <ul className="m-0 grid list-none gap-1.5 p-0">
        {rows.map((row) => (
          <li key={row.name} className="flex min-w-0 items-start gap-2">
            <ToolIcon name={row.name} />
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
