import { useCallback, useId } from "react";
import { usePopoverShell, type PopoverPlaceInput } from "../../hooks/usePopoverShell";
import { cn } from "../../lib/cn";
import { NETWORK_APPROVAL_OPTIONS, networkApprovalLabel } from "../../lib/networkApproval";
import {
  POPOVER_MARGIN,
  popoverAvailableHeight,
  popoverLeft,
  popoverOpensAbove,
  popoverTop,
  popoverWidth,
} from "../../lib/popoverPlacement";
import type { NetworkApproval } from "../../types";
import { CheckIcon, GlobeIcon } from "../icons";

const PICKER_WIDTH = 300;

/** 会話の通信モード。実行中でも変えられる (次の bash から効く) ため、モデルの設定とは分けて置く */
export function NetworkApprovalPicker({
  value,
  disabled,
  singleColumn,
  onChange,
}: {
  value: NetworkApproval;
  disabled: boolean;
  singleColumn: boolean;
  onChange: (value: NetworkApproval) => void;
}) {
  const pickerId = useId();

  const size = useCallback(({ popover, trigger, viewport }: PopoverPlaceInput) => {
    if (trigger === null) return;
    const anchor = trigger.getBoundingClientRect();
    const above = popoverOpensAbove(anchor, viewport.height);
    popover.style.width = `${popoverWidth(PICKER_WIDTH, viewport.width)}px`;
    popover.style.maxHeight = `${popoverAvailableHeight(anchor, viewport.height, above)}px`;
  }, []);

  const place = useCallback(({ popover, trigger, viewport }: PopoverPlaceInput) => {
    if (trigger === null) return null;
    const anchor = trigger.getBoundingClientRect();
    const above = popoverOpensAbove(anchor, viewport.height);
    return {
      left: popoverLeft(anchor, popoverWidth(PICKER_WIDTH, viewport.width), viewport.width),
      top: popoverTop(anchor, popover.getBoundingClientRect().height, above, viewport.height),
    };
  }, []);

  const { triggerProps, popoverProps, containerProps, close } = usePopoverShell(place, POPOVER_MARGIN, {
    reposition: ({ place: placeNow }) => placeNow(),
    exitOnBlur: ({ close: closeNow }) => closeNow(),
    size,
    openFocus: () => null,
  });

  return (
    <div className="contents" {...containerProps}>
      <button
        type="button"
        {...triggerProps}
        aria-haspopup="dialog"
        aria-controls={pickerId}
        aria-label={`外部通信（${networkApprovalLabel(value)}）`}
        title={`外部通信: ${networkApprovalLabel(value)}`}
        popoverTarget={pickerId}
        popoverTargetAction="toggle"
        disabled={disabled}
        className={cn(
          "composer-model-trigger shrink-0 hover:text-accent-text focus-visible:text-accent-text",
          value === "auto" ? "text-warn" : "text-ink-faint",
        )}
      >
        {/* 文字の字面は行の中央より下に寄るため、箱の中央揃えだけではアイコンが浮いて見える */}
        <span className="shrink-0 translate-y-px [&>svg]:size-3">
          <GlobeIcon />
        </span>
        {/* 狭い幅ではモデル名の幅を残すため、既定の確認は文字を省く。自動は色だけに頼らず文字でも示す */}
        {singleColumn && value === "ask" ? null : (
          <span className="whitespace-nowrap">
            {singleColumn ? networkApprovalLabel(value) : `通信: ${networkApprovalLabel(value)}`}
          </span>
        )}
      </button>
      <div
        {...popoverProps}
        id={pickerId}
        popover="auto"
        role="dialog"
        aria-label="外部通信"
        className="popover-panel fixed inset-auto m-0 scrollbar-thin overflow-y-auto rounded-lg border border-line bg-panel p-1.5 shadow-panel"
      >
        <p className="m-0 px-2 pt-1 pb-1.5 text-2xs text-ink-faint singleColumn:text-1xs">この会話の外部通信</p>
        {NETWORK_APPROVAL_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            onClick={() => {
              if (option.value !== value) onChange(option.value);
              close();
            }}
            className={cn(
              "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors singleColumn:min-h-11",
              option.value === value ? "bg-accent-wash" : "hover:bg-hover",
            )}
          >
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="text-xs text-ink singleColumn:text-sm">{option.label}</span>
              <span className="text-2xs leading-relaxed text-ink-muted singleColumn:text-xs">{option.description}</span>
            </span>
            <span
              className={cn(
                "mt-0.5 shrink-0 text-accent-text transition-opacity",
                option.value === value ? "opacity-100" : "opacity-0",
              )}
            >
              <CheckIcon />
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
