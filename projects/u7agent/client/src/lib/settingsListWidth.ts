import { createDeviceSettingsStore, type DeviceSettingsStorage, type DeviceSettingsStore } from "./deviceSettingsStore";

export const SETTINGS_LIST_WIDTH_MIN = 248;
export const SETTINGS_LIST_WIDTH_MAX = 480;
/** 詳細側 (本文 / 編集フォーム / ファイルタブ) が潰れないよう残す最低幅 */
export const SETTINGS_LIST_DETAIL_MIN_WIDTH = 420;
export const SETTINGS_LIST_WIDTH_STEP = 16;
export const SETTINGS_LIST_WIDTH_STORE_LIMIT = 2000;
export const SKILL_LIST_WIDTH_KEY = "u7agent-skill-list-width";

export type SettingsListWidthBounds = {
  min: number;
  max: number;
};

/** コンテナ幅から選べる下限 / 上限を導く。未計測 (0 以下) は推測せず null を返す */
export function settingsListWidthBounds(containerWidth: number): SettingsListWidthBounds | null {
  const container = Math.round(containerWidth);
  if (container <= 0) return null;
  const min = SETTINGS_LIST_WIDTH_MIN;
  const max = Math.max(min, Math.min(SETTINGS_LIST_WIDTH_MAX, container - SETTINGS_LIST_DETAIL_MIN_WIDTH));
  return { min, max };
}

export function canResizeSettingsList(bounds: SettingsListWidthBounds | null): boolean {
  return bounds !== null && bounds.max > bounds.min;
}

export function clampSettingsListWidth(width: number, bounds: SettingsListWidthBounds): number {
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(width)));
}

/** 未計測でも CSS 変数へ未定義を渡さないよう常に px 数値を返す */
export function settingsListWidth(requested: number | null, containerWidth: number): number {
  const bounds = settingsListWidthBounds(containerWidth);
  if (bounds === null) return requested ?? SETTINGS_LIST_WIDTH_MIN;
  return requested === null ? SETTINGS_LIST_WIDTH_MIN : clampSettingsListWidth(requested, bounds);
}

export function stepSettingsListWidth(width: number, delta: number, bounds: SettingsListWidthBounds): number {
  return clampSettingsListWidth(width + delta, bounds);
}

export function parseSettingsListWidth(raw: string | null): number | null {
  if (raw === null || !/^[0-9]+$/.test(raw)) return null;
  const width = Number(raw);
  if (width <= 0 || width > SETTINGS_LIST_WIDTH_STORE_LIMIT) return null;
  return width;
}

export function createSettingsListWidthStore(
  key: string,
  storage?: DeviceSettingsStorage | null,
): DeviceSettingsStore<number | null> {
  return createDeviceSettingsStore<number | null>(storage, {
    key,
    parse: parseSettingsListWidth,
    serialize: (width) => (width === null ? null : String(width)),
    fallback: () => null,
  });
}

export const skillListWidthStore = createSettingsListWidthStore(SKILL_LIST_WIDTH_KEY);
