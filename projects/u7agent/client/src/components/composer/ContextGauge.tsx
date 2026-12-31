import { useCallback, useId, type CSSProperties } from "react";
import { usePopoverShell, type PopoverPlaceInput } from "../../hooks/usePopoverShell";
import { cn } from "../../lib/cn";
import {
  POPOVER_MARGIN,
  popoverAvailableHeight,
  popoverLeft,
  popoverOpensAbove,
  popoverTop,
} from "../../lib/popoverPlacement";
import type { ContextGauge as Gauge } from "../../lib/usageFormat";

const LABEL = "コンテキスト使用量";

const toneClass = (gauge: Gauge) =>
  gauge.level === "danger" ? "text-danger-text" : gauge.level === "warn" ? "text-warn" : "text-ink-faint";

/** 文脈の使用量。幅の狭い画面ではモデル名に場所を譲り、内訳は押したときに出す */
export function ContextGauge({ gauge, singleColumn }: { gauge: Gauge; singleColumn: boolean }) {
  if (singleColumn) return <CompactGauge gauge={gauge} />;
  return (
    <span className={cn("shrink-0 font-sans text-2xs whitespace-nowrap tabular-nums", toneClass(gauge))}>
      Context
      <span
        role="progressbar"
        aria-label={LABEL}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={gauge.fill === null ? undefined : Math.round(gauge.fill * 100)}
        className="mx-1 inline-block h-1.25 w-10 overflow-hidden rounded-full bg-line-strong align-middle"
      >
        <GaugeFill fill={gauge.fill} />
      </span>{" "}
      {gauge.percent} <span className="text-ink-ghost">{gauge.detail}</span>
    </span>
  );
}

function CompactGauge({ gauge }: { gauge: Gauge }) {
  const panelId = useId();
  const size = useCallback(({ popover, trigger, viewport }: PopoverPlaceInput) => {
    if (trigger === null) return;
    const anchor = trigger.getBoundingClientRect();
    const above = popoverOpensAbove(anchor, viewport.height);
    popover.style.maxWidth = `${viewport.width - POPOVER_MARGIN * 2}px`;
    popover.style.maxHeight = `${popoverAvailableHeight(anchor, viewport.height, above)}px`;
  }, []);
  const place = useCallback(({ popover, trigger, viewport }: PopoverPlaceInput) => {
    if (trigger === null) return null;
    const anchor = trigger.getBoundingClientRect();
    const above = popoverOpensAbove(anchor, viewport.height);
    // 開く動きの transform に左右されない寸法で測る
    const { offsetWidth: width, offsetHeight: height } = popover;
    return {
      left: popoverLeft(anchor, width, viewport.width),
      top: popoverTop(anchor, height, above, viewport.height),
    };
  }, []);
  const { triggerProps, popoverProps, containerProps } = usePopoverShell(place, POPOVER_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close }) => close(),
    size,
    openFocus: () => null,
  });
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
        className={cn("composer-model-trigger shrink-0 tabular-nums", toneClass(gauge))}
      >
        <span aria-hidden="true" className="h-1.25 w-7 overflow-hidden rounded-full bg-line-strong">
          <GaugeFill fill={gauge.fill} />
        </span>
        {gauge.percent}
      </button>
      <div
        {...popoverProps}
        id={panelId}
        popover="auto"
        role="dialog"
        aria-label={LABEL}
        className="popover-panel fixed inset-auto m-0 w-max scrollbar-thin overflow-y-auto rounded-lg border border-line bg-panel p-3 shadow-panel"
      >
        <p className="m-0 text-sm text-ink">{LABEL}</p>
        <p
          className={cn(
            "m-0 pt-1 text-xs tabular-nums",
            gauge.level === "normal" ? "text-ink-muted" : toneClass(gauge),
          )}
        >
          {gauge.percent} {gauge.detail}
        </p>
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
