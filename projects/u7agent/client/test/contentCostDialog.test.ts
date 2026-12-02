// 帯の [設定] から開くコスト表示のモーダル。静的描画でヘッダー・フッターの並び、
// OFF 時の URL 非活性、保存中の操作無効化、singleColumn の文字サイズを固定する。

import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { ContentCostDialog, type ContentCostDialogProps } from "../src/components/content-settings/ContentCostDialog";
import type { ContentSettingsResponse } from "../src/types";

const BASE_SETTINGS: ContentSettingsResponse = {
  configured: true,
  provider: "openrouter",
  keyStored: true,
  keyAvailable: true,
  keyEvaluated: true,
  keyErrorMessage: null,
  keyEpoch: 0,
  enabled: true,
  disabledMessage: "コンテンツ生成は無効化されています。",
  runtimeAvailable: true,
  bgm: { model: "google/lyria-3-clip-preview", format: "mp3", expectedDurationSeconds: 30 },
  cost: { enabled: false, url: "https://cost-master.example.com/api/models", fetchedAt: 0, version: 3 },
  image: {
    model: "openai/gpt-image-2",
    provider: "openrouter",
    auth: { state: "configured", kind: "api_key" },
    models: [],
    catalogSource: "live",
    fetchedAt: null,
    parametersByModel: {},
  },
  speech: { model: null, voice: "", models: [], catalogSource: "live", fetchedAt: null },
};

function render(
  overrides: Partial<ContentCostDialogProps> = {},
  costOverrides: Partial<ContentSettingsResponse["cost"]> = {},
): string {
  return renderToStaticMarkup(
    createElement(ContentCostDialog, {
      settings: { ...BASE_SETTINGS, cost: { ...BASE_SETTINGS.cost, ...costOverrides } },
      busy: false,
      onSave: async () => ({ ok: true as const }),
      onClose: () => {},
      ...overrides,
    }),
  );
}

test("ヘッダーは X だけで閉じ、フッターはキャンセルの右に保存を置く", () => {
  const html = render();
  assert.ok(html.includes("CONTENT"));
  assert.ok(html.includes("コスト表示"));
  const closeTag = html.match(/<button[^>]*aria-label="閉じる"[^>]*>/)?.[0] ?? "";
  assert.ok(closeTag.includes('title="閉じる"'));
  assert.equal(html.includes(">閉じる<"), false, "ヘッダーに閉じるの文字を置かない");
  const footer = html.slice(html.indexOf("<footer"));
  const cancelAt = footer.indexOf(">キャンセル<");
  const submitAt = footer.indexOf(">保存<");
  assert.ok(cancelAt >= 0, "キャンセルがフッター内にある");
  assert.ok(submitAt >= 0, "保存がフッター内にある");
  assert.ok(cancelAt < submitAt, "保存はキャンセルの右に置く");
});

test("OFF の間は URL を編集させず、未変更では保存を無効にする", () => {
  const html = render();
  assert.match(html, /aria-label="コストマスタのURL"[^>]*disabled=""/);
  assert.ok(html.includes("OFF の間は取得も価格表示もしません"));
  assert.match(html, /<button[^>]*type="submit"[^>]*disabled=""/);
});

test("ON かつ非保存中なら URL 入力を有効にし、保存中はすべて無効にする", () => {
  const enabledHtml = render({}, { enabled: true });
  const inputTag = enabledHtml.match(/<input[^>]*aria-label="コストマスタのURL"[^>]*>/)?.[0] ?? "";
  assert.ok(inputTag !== "");
  assert.equal(inputTag.includes("disabled"), false);
  assert.ok(enabledHtml.includes("手動の [カタログ更新] のときだけ取得します"));

  const busyHtml = render({ busy: true }, { enabled: true });
  assert.match(busyHtml, /role="switch"[^>]*disabled=""/);
  assert.match(busyHtml, /aria-label="コストマスタのURL"[^>]*disabled=""/);
  assert.match(busyHtml, /<button[^>]*type="submit"[^>]*disabled=""/);
});

test("singleColumn では iOS ズーム回避のため URL 入力を text-md にする", () => {
  const html = render({ singleColumn: true }, { enabled: true });
  assert.match(html, /<input[^>]*class="field text-md"[^>]*aria-label="コストマスタのURL"/);
});
