import { useCallback, useEffect, useId, useState, type CSSProperties } from "react";
import { usePopoverShell, type PopoverPlaceInput } from "../../hooks/usePopoverShell";
import { cn } from "../../lib/cn";
import {
  POPOVER_MARGIN,
  popoverAvailableHeight,
  popoverOpensAbove,
  popoverRightAlignedLeft,
  popoverTop,
  popoverWidth,
} from "../../lib/popoverPlacement";
import type { ContextGauge as Gauge } from "../../lib/usageFormat";
import type { ContextBreakdown, ContextUsage } from "../../types";
import { ReloadButton } from "../ReloadButton";
import { ContextBreakdownView } from "./ContextBreakdownView";

const LABEL = "コンテキスト使用量";
const PANEL_WIDTH = 440;
const PANEL_MAX_HEIGHT = 640;

const toneClass = (gauge: Gauge) =>
  gauge.level === "danger" ? "text-danger-text" : gauge.level === "warn" ? "text-warn" : "text-ink-faint";

type LoadBreakdown = () => Promise<ContextBreakdown>;
type Loaded = { load: LoadBreakdown; data?: ContextBreakdown; failed: boolean };

/** 開いている間だけ取る。使用量が変わったら取り直し、届くまでは前の内訳を残す */
function useContextBreakdown(load: LoadBreakdown | undefined, context: ContextUsage | undefined, open: boolean) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open || load === undefined) return;
    let stale = false;
    load().then(
      (data) => {
        if (!stale) setLoaded({ load, data, failed: false });
      },
      () => {
        if (!stale) setLoaded((prev) => ({ load, data: prev?.load === load ? prev.data : undefined, failed: true }));
      },
    );
    return () => {
      stale = true;
    };
  }, [attempt, context, load, open]);
  const current = loaded?.load === load ? loaded : undefined;
  return { data: current?.data, failed: current?.failed ?? false, retry: () => setAttempt((value) => value + 1) };
}

/** 文脈の使用量。幅の狭い画面ではモデル名に場所を譲って割合だけを出し、押すと内訳を開く */
export function ContextGauge({
  gauge,
  context,
  singleColumn,
  loadBreakdown,
}: {
  gauge: Gauge;
  context?: ContextUsage;
  singleColumn: boolean;
  loadBreakdown?: LoadBreakdown;
}) {
  const panelId = useId();
  const size = useCallback(({ popover, trigger, viewport }: PopoverPlaceInput) => {
    if (trigger === null) return;
    const anchor = trigger.getBoundingClientRect();
    const above = popoverOpensAbove(anchor, viewport.height);
    popover.style.width = `${popoverWidth(PANEL_WIDTH, viewport.width)}px`;
    popover.style.maxHeight = `${Math.min(PANEL_MAX_HEIGHT, popoverAvailableHeight(anchor, viewport.height, above))}px`;
  }, []);
  const place = useCallback(({ popover, trigger, viewport }: PopoverPlaceInput) => {
    if (trigger === null) return null;
    const anchor = trigger.getBoundingClientRect();
    const above = popoverOpensAbove(anchor, viewport.height);
    // 開く動きの transform に左右されない寸法で測る
    const { offsetWidth: width, offsetHeight: height } = popover;
    return {
      left: popoverRightAlignedLeft(anchor, width, viewport.width),
      top: popoverTop(anchor, height, above, viewport.height),
    };
  }, []);
  const { triggerProps, popoverProps, containerProps, isOpen } = usePopoverShell(place, POPOVER_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close }) => close(),
    size,
    openFocus: () => null,
  });
  const breakdown = useContextBreakdown(loadBreakdown, context, isOpen);

  // 上向きに開いた面は、行の開閉で高さが変わるたびに上端を計算し直さないとトリガーへ重なる
  const [, setContentHeight] = useState(0);
  const observeContent = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return;
    const observer = new ResizeObserver(() => setContentHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="contents" {...containerProps}>
      <button
        type="button"
        {...triggerProps}
        aria-haspopup="dialog"
        aria-controls={panelId}
        aria-label={`${LABEL}（${gauge.percent}）`}
        popoverTarget={panelId}
        popoverTargetAction="toggle"
        className={cn(
          "composer-model-trigger shrink-0 whitespace-nowrap tabular-nums hover:text-accent-text focus-visible:text-accent-text",
          toneClass(gauge),
        )}
      >
        {singleColumn ? null : "Context"}
        <span
          aria-hidden="true"
          className={cn("h-1.25 overflow-hidden rounded-full bg-line-strong", singleColumn ? "w-7" : "w-10")}
        >
          <GaugeFill fill={gauge.fill} />
        </span>
        {gauge.percent}
        {singleColumn ? null : <span className="text-ink-ghost">{gauge.detail}</span>}
      </button>
      <div
        // popoverProps の onKeyDown は矢印キーを項目の移動に使う。ここはスクロールに残す
        ref={popoverProps.ref}
        tabIndex={popoverProps.tabIndex}
        id={panelId}
        popover="auto"
        role="dialog"
        aria-label={LABEL}
        className="popover-panel fixed inset-auto m-0 scrollbar-thin overflow-y-auto overscroll-contain rounded-lg border border-line bg-panel text-left shadow-panel"
      >
        <div ref={observeContent} className="p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 tabular-nums">
            <p
              className={cn(
                "m-0 text-md font-semibold",
                gauge.level === "normal" ? "text-ink-strong" : toneClass(gauge),
              )}
            >
              {gauge.percent} 使用中
            </p>
            <p className="m-0 text-2xs text-ink-muted">{gauge.detail.replace(/[()]/g, "")} トークン</p>
          </div>
          <div aria-hidden="true" className="mt-2 h-1.5 overflow-hidden rounded-full bg-line text-ink-muted">
            <GaugeFill fill={gauge.fill} />
          </div>
          {loadBreakdown === undefined ? null : breakdown.data ? (
            <ContextBreakdownView breakdown={breakdown.data} open={isOpen} />
          ) : breakdown.failed ? null : (
            <p className="m-0 pt-3 text-2xs text-ink-muted">内訳を読み込んでいます…</p>
          )}
          {breakdown.failed ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 pt-3 text-2xs text-warn-text"
            >
              内訳を取得できませんでした
              <ReloadButton onClick={breakdown.retry}>再取得</ReloadButton>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function GaugeFill({ fill }: { fill: number | null }) {
  // 極小の百分率でも「空」と見分けが付くように最小幅を持たせる
  return fill === null || fill <= 0 ? null : (
    <span
      className="block h-full w-(--gauge-fill) min-w-0.5 rounded-full bg-current"
      style={{ "--gauge-fill": `${fill * 100}%` } as CSSProperties}
    />
  );
}
