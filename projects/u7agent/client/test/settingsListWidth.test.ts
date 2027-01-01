import assert from "node:assert/strict";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { SettingsListResizeHandle } from "../src/components/SettingsListResizeHandle";
import type { DeviceSettingsStorage } from "../src/lib/deviceSettingsStore";
import {
  canResizeSettingsList,
  clampSettingsListWidth,
  createSettingsListWidthStore,
  parseSettingsListWidth,
  SETTINGS_LIST_DETAIL_MIN_WIDTH,
  SETTINGS_LIST_WIDTH_MAX,
  SETTINGS_LIST_WIDTH_MIN,
  SETTINGS_LIST_WIDTH_STEP,
  SETTINGS_LIST_WIDTH_STORE_LIMIT,
  settingsListWidth,
  settingsListWidthBounds,
  SKILL_LIST_WIDTH_KEY,
  stepSettingsListWidth,
  type SettingsListWidthBounds,
} from "../src/lib/settingsListWidth";

test("bounds はコンテナ幅から詳細の最低幅を引いて上限を決め、未計測 (0 以下) は null にする", () => {
  assert.equal(SETTINGS_LIST_WIDTH_MIN, 248);
  assert.equal(SETTINGS_LIST_WIDTH_MAX, 480);
  assert.equal(SETTINGS_LIST_DETAIL_MIN_WIDTH, 420);
  assert.equal(SETTINGS_LIST_WIDTH_STEP, 16);
  assert.equal(SETTINGS_LIST_WIDTH_STORE_LIMIT, 2000);
  assert.equal(SKILL_LIST_WIDTH_KEY, "u7agent-skill-list-width");
  assert.equal(settingsListWidthBounds(0), null);
  assert.equal(settingsListWidthBounds(-1), null);
  assert.equal(settingsListWidthBounds(0.4), null);
  assert.deepEqual(settingsListWidthBounds(668), { min: 248, max: 248 });
  assert.deepEqual(settingsListWidthBounds(669), { min: 248, max: 249 });
  assert.deepEqual(settingsListWidthBounds(800), { min: 248, max: 380 });
  assert.deepEqual(settingsListWidthBounds(900), { min: 248, max: 480 });
  assert.deepEqual(settingsListWidthBounds(1440), { min: 248, max: 480 });
});

test("幅を選べるのは max > min のときだけ", () => {
  assert.equal(canResizeSettingsList(null), false);
  assert.equal(canResizeSettingsList(settingsListWidthBounds(667)), false);
  assert.equal(canResizeSettingsList(settingsListWidthBounds(668)), false);
  assert.equal(canResizeSettingsList(settingsListWidthBounds(669)), true);
  assert.equal(canResizeSettingsList(settingsListWidthBounds(900)), true);
});

test("表示幅は未計測でも常に px を返し、計測後は保存値を clamp する", () => {
  assert.equal(settingsListWidth(null, 0), 248);
  assert.equal(settingsListWidth(400, 0), 400);
  assert.equal(settingsListWidth(null, 1200), 248);
  assert.equal(settingsListWidth(480, 1200), 480);
  assert.equal(settingsListWidth(480, 800), 380);
  assert.equal(settingsListWidth(480, 1200), 480);
  const wide = settingsListWidthBounds(1200) as SettingsListWidthBounds;
  assert.equal(clampSettingsListWidth(300.6, wide), 301);
});

test("キーボードの 1 歩は 16px で、端では止まる", () => {
  const bounds = settingsListWidthBounds(1200) as SettingsListWidthBounds;
  assert.equal(stepSettingsListWidth(248, SETTINGS_LIST_WIDTH_STEP, bounds), 264);
  assert.equal(stepSettingsListWidth(300, -SETTINGS_LIST_WIDTH_STEP, bounds), 284);
  assert.equal(stepSettingsListWidth(bounds.max, SETTINGS_LIST_WIDTH_STEP, bounds), bounds.max);
  assert.equal(stepSettingsListWidth(bounds.min, -SETTINGS_LIST_WIDTH_STEP, bounds), bounds.min);
});

test("保存値は整数だけを採り、壊れていれば未設定として捨てる", () => {
  assert.equal(parseSettingsListWidth("320"), 320);
  assert.equal(parseSettingsListWidth(String(SETTINGS_LIST_WIDTH_STORE_LIMIT)), 2000);
  assert.equal(parseSettingsListWidth("0"), null);
  assert.equal(parseSettingsListWidth("-5"), null);
  assert.equal(parseSettingsListWidth("320.5"), null);
  assert.equal(parseSettingsListWidth(String(SETTINGS_LIST_WIDTH_STORE_LIMIT + 1)), null);
  assert.equal(parseSettingsListWidth("wide"), null);
  assert.equal(parseSettingsListWidth(" 320"), null);
  assert.equal(parseSettingsListWidth(""), null);
  assert.equal(parseSettingsListWidth(null), null);
});

class MemoryStorage implements DeviceSettingsStorage {
  value: string | null = null;
  getItem(): string | null {
    return this.value;
  }
  setItem(_key: string, next: string): void {
    this.value = next;
  }
  removeItem(): void {
    this.value = null;
  }
}

test("store は指定したキーを読み書きし、未指定へ戻すとキーを消す", () => {
  const storage = new MemoryStorage();
  const store = createSettingsListWidthStore(SKILL_LIST_WIDTH_KEY, storage);
  assert.equal(store.read(), null);
  store.write(360);
  assert.equal(storage.value, "360");
  assert.equal(store.read(), 360);
  storage.value = "360.5";
  assert.equal(createSettingsListWidthStore(SKILL_LIST_WIDTH_KEY, storage).read(), null);
  store.write(null);
  assert.equal(storage.value, null);
  assert.equal(store.read(), null);
});

test("ハンドルは読み上げ用の属性と境界の中央の位置を持つ", () => {
  const html = renderToStaticMarkup(
    createElement(SettingsListResizeHandle, {
      ariaLabel: "スキル一覧の幅",
      width: 320,
      min: 248,
      max: 480,
      preview: () => {},
      commit: () => {},
      reset: () => {},
    }),
  );
  assert.ok(html.includes('role="separator"'));
  assert.ok(html.includes('aria-label="スキル一覧の幅"'));
  assert.ok(html.includes('aria-orientation="vertical"'));
  assert.ok(html.includes('aria-valuemin="248"'));
  assert.ok(html.includes('aria-valuemax="480"'));
  assert.ok(html.includes('aria-valuenow="320"'));
  assert.ok(html.includes('tabindex="0"'));
  assert.ok(html.includes("left-[calc(var(--settings-list-width)_-_4px)]"));
});
