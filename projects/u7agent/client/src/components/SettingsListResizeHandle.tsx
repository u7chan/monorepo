import { useRef, type KeyboardEvent } from "react";
import { usePointerDrag } from "../hooks/usePointerDrag";
import type { SettingsListResize } from "../hooks/useSettingsListWidth";
import {
  clampSettingsListWidth,
  SETTINGS_LIST_WIDTH_STEP,
  stepSettingsListWidth,
  type SettingsListWidthBounds,
} from "../lib/settingsListWidth";

export type SettingsListResizeHandleProps = Omit<SettingsListResize, "resizable"> & {
  ariaLabel: string;
};

/** 一覧列と詳細列の境界に重ねる幅ハンドル。位置は `--settings-list-width` に追随させる */
export function SettingsListResizeHandle({
  ariaLabel,
  width,
  min,
  max,
  preview,
  commit,
  reset,
}: SettingsListResizeHandleProps) {
  const handleRef = useRef<HTMLDivElement>(null);
  const bounds: SettingsListWidthBounds = { min, max };

  const drag = usePointerDrag({
    start: width,
    move: (deltaX, start) => {
      const next = clampSettingsListWidth(start + deltaX, bounds);
      preview(next);
      handleRef.current?.setAttribute("aria-valuenow", String(next));
      return next;
    },
    end: (value, start) => {
      handleRef.current?.setAttribute("aria-valuenow", String(value));
      if (value !== start) commit(value);
    },
  });

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const delta = event.key === "ArrowRight" ? SETTINGS_LIST_WIDTH_STEP : -SETTINGS_LIST_WIDTH_STEP;
      event.preventDefault();
      commit(stepSettingsListWidth(width, delta, bounds));
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      commit(event.key === "Home" ? min : max);
    }
  };

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-label={ariaLabel}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      className="panel-resize-handle absolute inset-y-0 left-[calc(var(--settings-list-width)_-_4px)] w-2 cursor-col-resize touch-none outline-none hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:ring-1 focus-visible:ring-focus focus-visible:ring-inset"
      onDoubleClick={reset}
      onKeyDown={handleKeyDown}
      {...drag}
    />
  );
}
