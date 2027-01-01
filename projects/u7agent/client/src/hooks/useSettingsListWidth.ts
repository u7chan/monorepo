import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { DeviceSettingsStore } from "../lib/deviceSettingsStore";
import {
  canResizeSettingsList,
  settingsListWidth,
  settingsListWidthBounds,
  SETTINGS_LIST_WIDTH_MIN,
} from "../lib/settingsListWidth";

export type SettingsListResize = {
  width: number;
  min: number;
  max: number;
  resizable: boolean;
  /** ドラッグ中は state を動かさず CSS 変数だけを書き換える */
  preview(width: number): void;
  commit(width: number): void;
  reset(): void;
};

export type SettingsListWidth = SettingsListResize & {
  containerRef: RefObject<HTMLDivElement | null>;
};

/** 設定の一覧と詳細を並べる面の左列幅。`active` が false→true に切り替わった後も再計測する */
export function useSettingsListWidth(store: DeviceSettingsStore<number | null>, active: boolean): SettingsListWidth {
  const [requested, setRequested] = useState<number | null>(() => store.read());
  const [containerWidth, setContainerWidth] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const bounds = settingsListWidthBounds(containerWidth);
  const width = settingsListWidth(requested, containerWidth);

  useLayoutEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const nextWidth = container.clientWidth;
      setContainerWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [active]);

  const syncCssWidth = useCallback((nextRequested: number | null) => {
    const container = containerRef.current;
    if (!container) return;
    const nextWidth = settingsListWidth(nextRequested, container.clientWidth);
    container.style.setProperty("--settings-list-width", `${nextWidth}px`);
  }, []);

  const preview = useCallback((next: number) => {
    containerRef.current?.style.setProperty("--settings-list-width", `${next}px`);
  }, []);

  const commit = useCallback(
    (next: number) => {
      setRequested(next);
      store.write(next);
      // React の表示幅が前後で同じだと style を書き戻さず、preview の値が残るため直接反映する
      syncCssWidth(next);
    },
    [store, syncCssWidth],
  );

  const reset = useCallback(() => {
    setRequested(null);
    store.write(null);
    syncCssWidth(null);
  }, [store, syncCssWidth]);

  return {
    containerRef,
    width,
    min: bounds?.min ?? SETTINGS_LIST_WIDTH_MIN,
    max: bounds?.max ?? SETTINGS_LIST_WIDTH_MIN,
    resizable: canResizeSettingsList(bounds),
    preview,
    commit,
    reset,
  };
}
