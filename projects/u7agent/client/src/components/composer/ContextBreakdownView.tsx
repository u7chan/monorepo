import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { cn } from "../../lib/cn";
import {
  popoverAvailableHeight,
  popoverLeft,
  popoverOpensAbove,
  popoverTop,
  popoverWidth,
} from "../../lib/popoverPlacement";
import { formatKiloTokens, formatShare } from "../../lib/usageFormat";
import type { ContextBreakdown, ContextBreakdownGroup, ContextBreakdownItem } from "../../types";
import { CloseIcon, DisclosureChevronIcon } from "../icons";

const GROUP_LABELS: Record<ContextBreakdownGroup["id"], string> = {
  system: "システムプロンプト",
  tools: "ツール定義",
  skills: "Skill の description",
  conversation: "会話",
  toolResults: "ツールの実行結果",
};

const GROUP_COLORS: Record<ContextBreakdownGroup["id"], string> = {
  system: cn("bg-viz-1"),
  tools: cn("bg-viz-2"),
  skills: cn("bg-viz-3"),
  conversation: cn("bg-viz-4"),
  toolResults: cn("bg-viz-5"),
};

const PREVIEW_WIDTH = 520;
const PREVIEW_MAX_HEIGHT = 360;
const HOVER_OPEN_MS = 150;
/** 項目からカードへマウスを移す間の猶予 */
const HOVER_CLOSE_MS = 200;

type Preview = { source: HTMLButtonElement; label: string; text: string; pinned: boolean };

/** 項目の文面のカード。パネルの DOM の中に置くので、native popover の入れ子として扱われ、開いてもパネルは閉じない */
function useTextPreview(panelOpen: boolean) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<Preview | null>(null);

  const cancel = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => cancel, [cancel]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (card === null || preview === null) return;
    const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
    const anchor = preview.source.getBoundingClientRect();
    const above = popoverOpensAbove(anchor, viewport.height);
    const width = popoverWidth(PREVIEW_WIDTH, viewport.width);
    card.style.width = `${width}px`;
    card.style.maxHeight = `${Math.min(PREVIEW_MAX_HEIGHT, popoverAvailableHeight(anchor, viewport.height, above))}px`;
    if (!card.matches(":popover-open")) card.showPopover();
    card.style.left = `${popoverLeft(anchor, width, viewport.width)}px`;
    card.style.top = `${popoverTop(anchor, card.offsetHeight, above, viewport.height)}px`;
    if (preview.pinned) card.focus();
  }, [preview]);

  const close = useCallback(() => {
    cancel();
    if (cardRef.current?.matches(":popover-open")) cardRef.current.hidePopover();
  }, [cancel]);

  // 閉じたパネルの中でカードが開くと、見えないまま top layer に残って次の Escape を消費する
  useEffect(() => {
    if (!panelOpen) close();
  }, [close, panelOpen]);

  return {
    cardRef,
    preview,
    cancel,
    close,
    pin: (next: Omit<Preview, "pinned">) => {
      cancel();
      setPreview({ ...next, pinned: true });
    },
    hover: (next: Omit<Preview, "pinned">) => {
      cancel();
      if (!panelOpen || preview?.pinned) return;
      timer.current = window.setTimeout(() => setPreview({ ...next, pinned: false }), HOVER_OPEN_MS);
    },
    leave: () => {
      cancel();
      if (!preview?.pinned) timer.current = window.setTimeout(close, HOVER_CLOSE_MS);
    },
    onBeforeClose: () => {
      // 閉じる前に戻さないと焦点が body へ抜け、パネルの exitOnBlur がパネルごと閉じる
      if (cardRef.current?.contains(document.activeElement)) preview?.source.focus({ preventScroll: true });
    },
    onClosed: () => setPreview(null),
  };
}

export function ContextBreakdownView({ breakdown, open }: { breakdown: ContextBreakdown; open: boolean }) {
  const { context, groups } = breakdown;
  const used = groups.reduce((sum, group) => sum + group.tokens, 0);
  const free = context?.tokens == null ? undefined : Math.max(0, context.contextWindow - context.tokens);
  const [focused, setFocused] = useState<ContextBreakdownGroup["id"] | null>(null);
  const titleId = useId();
  const card = useTextPreview(open);
  const { preview } = card;

  return (
    <section aria-label="使用中の内訳（推定）" className="pt-3 tabular-nums">
      <p className="m-0 text-2xs text-ink-muted">使用中の内訳（推定）</p>
      <div aria-hidden="true" className="my-1.5 flex h-5 gap-0.5 overflow-hidden rounded">
        {groups.map((group) =>
          group.tokens > 0 ? (
            <span
              key={group.id}
              className={cn(
                "w-(--share) min-w-px transition-all motion-reduce:transition-none",
                GROUP_COLORS[group.id],
                focused !== null && focused !== group.id && "opacity-30",
              )}
              style={{ "--share": `${(group.tokens / used) * 100}%` } as CSSProperties}
            />
          ) : null,
        )}
      </div>
      {groups.map((group) => (
        <details
          key={group.id}
          className="border-t border-line/60"
          onPointerEnter={() => setFocused(group.id)}
          onPointerLeave={() => setFocused(null)}
          onToggle={card.close}
        >
          <summary className="disclosure-summary flex min-h-9 cursor-pointer items-center gap-2 text-xs text-ink outline-none focus-visible:ring-1 focus-visible:ring-focus focus-visible:ring-inset singleColumn:min-h-11">
            <span aria-hidden="true" className={cn("size-2.5 shrink-0 rounded-xs", GROUP_COLORS[group.id])} />
            <span className="min-w-0 flex-1">
              {GROUP_LABELS[group.id]}
              {group.count ? `（${group.count}個）` : null}
            </span>
            <span>{formatKiloTokens(group.tokens)}</span>
            <span className="w-9 text-right text-2xs text-ink-muted">{formatShare(group.tokens, used)}</span>
            <DisclosureChevronIcon />
          </summary>
          <ul className="m-0 grid list-none gap-0.5 p-0 pr-16 pb-2 pl-4.5 text-2xs text-ink-muted">
            {group.items.length === 0 ? <li>まだありません</li> : null}
            {group.items.map((item) => (
              <li key={item.label} className="flex items-baseline justify-between gap-3">
                <ItemLabel
                  item={item}
                  card={card}
                  expanded={preview?.label === item.label && preview.text === item.text}
                />
                <span className="shrink-0">{formatKiloTokens(item.tokens)}</span>
              </li>
            ))}
          </ul>
        </details>
      ))}
      {free === undefined ? null : (
        <div className="flex min-h-9 items-center gap-2 border-t border-line/60 text-xs text-ink singleColumn:min-h-11">
          <span aria-hidden="true" className="size-2.5 shrink-0 rounded-xs border border-ink-faint" />
          <span className="flex-1">空き</span>
          <span className="pr-16">{formatKiloTokens(free)}</span>
        </div>
      )}
      <div
        ref={card.cardRef}
        popover="auto"
        role="dialog"
        aria-labelledby={titleId}
        tabIndex={-1}
        onPointerEnter={card.cancel}
        onPointerLeave={card.leave}
        onBeforeToggle={(event) => {
          if (event.newState === "closed") card.onBeforeClose();
        }}
        onToggle={(event) => {
          if (event.newState === "closed") card.onClosed();
        }}
        className="popover-panel fixed inset-auto m-0 flex-col overflow-hidden rounded-lg border border-line-strong bg-raised text-left shadow-panel open:flex"
      >
        <header className="flex min-h-9 shrink-0 items-center gap-2 border-b border-line pl-3 singleColumn:min-h-11">
          <h3 id={titleId} className="m-0 min-w-0 flex-1 text-xs font-semibold text-ink-strong">
            {preview?.label}
          </h3>
          {preview?.pinned ? (
            <button
              type="button"
              onClick={card.close}
              aria-label="閉じる"
              title="閉じる"
              className="btn-quiet size-9 shrink-0 p-0 singleColumn:size-11"
            >
              <CloseIcon />
            </button>
          ) : (
            <span className="pr-3 text-2xs text-ink-faint">クリックで固定</span>
          )}
        </header>
        <pre
          key={preview?.text}
          tabIndex={0}
          className="m-0 min-h-0 scrollbar-thin overflow-y-auto overscroll-contain px-3 py-2 font-mono text-2xs leading-relaxed break-words whitespace-pre-wrap text-ink-soft"
        >
          {preview?.text}
        </pre>
      </div>
    </section>
  );
}

function ItemLabel({
  item: { label, text },
  card,
  expanded,
}: {
  item: ContextBreakdownItem;
  card: ReturnType<typeof useTextPreview>;
  expanded: boolean;
}) {
  if (text === undefined) return <span className="min-w-0 py-0.5 break-words">{label}</span>;
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-expanded={expanded}
      onClick={(event) => card.pin({ source: event.currentTarget, label, text })}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") card.hover({ source: event.currentTarget, label, text });
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") card.leave();
      }}
      className={cn(
        "min-w-0 cursor-pointer py-0.5 text-left break-words underline decoration-dotted underline-offset-4 transition-colors hover:text-ink singleColumn:min-h-11",
        expanded && "text-ink",
      )}
    >
      {label}
    </button>
  );
}
