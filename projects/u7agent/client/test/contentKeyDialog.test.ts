// 帯の [登録] / [変更] から開くAPIキーのモーダル。静的描画でヘッダー・フッターの並び、
// 保存済み / 未設定 / runtime 不可 / busy の出し分けを固定する (帯の導線は contentSettingsPage.test.ts)。

import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { ContentKeyDialog, type ContentKeyDialogProps } from "../src/components/content-settings/ContentKeyDialog";

/** 「保存中」と「空入力」で同じ disabled になるため、保存の可否は入力ありの下書きで切り分ける */
const DRAFT = "sk-or-v1-0123456789";

function render(overrides: Partial<ContentKeyDialogProps> = {}): string {
  return renderToStaticMarkup(
    createElement(ContentKeyDialog, {
      keyStored: true,
      apiKey: "",
      busy: false,
      runtimeAvailable: true,
      providerName: "OpenRouter",
      onChange: () => {},
      onSubmit: async () => ({ ok: true as const }),
      onRemove: async () => ({ kind: "removed" as const }),
      onClose: () => {},
      ...overrides,
    }),
  );
}

const submitButton = (html: string): string =>
  /<button[^>]*type="submit"[^>]*>(?:(?!<\/button>)[\s\S])*<\/button>/.exec(html)?.[0] ?? "";
const removeButton = (html: string): string =>
  /<button[^>]*type="button"[^>]*>(?:(?!<\/button>)[\s\S])*削除(?:(?!<\/button>)[\s\S])*<\/button>/.exec(html)?.[0] ??
  "";

test("ヘッダーは X だけで閉じ、フッターは左に削除、右にキャンセルと主ボタンを並べる", () => {
  const html = render();
  assert.ok(html.includes("CONTENT"));
  assert.ok(html.includes("コンテンツ生成のAPIキー"));
  const closeTag = html.match(/<button[^>]*aria-label="閉じる"[^>]*>/)?.[0] ?? "";
  assert.ok(closeTag.includes('title="閉じる"'));
  assert.equal(html.includes(">閉じる<"), false, "ヘッダーに閉じるの文字を置かない");
  const footer = html.slice(html.indexOf("<footer"));
  const removeAt = footer.indexOf("削除");
  const cancelAt = footer.indexOf(">キャンセル<");
  const submitAt = footer.indexOf(">上書き保存<");
  assert.ok(removeAt >= 0, "削除がフッター内にある");
  assert.ok(cancelAt >= 0, "キャンセルがフッター内にある");
  assert.ok(submitAt >= 0, "主操作がフッター内にある");
  assert.ok(removeAt < cancelAt, "削除はフッター左端に置く");
  assert.ok(cancelAt < submitAt, "主操作はキャンセルの右に置く");
});

test("保存済みでは上書き保存と削除を出し、入力欄は下書きだけを映す", () => {
  const html = render();
  assert.ok(html.includes(">上書き保存<"), "保存済みは上書きとして出す");
  assert.ok(removeButton(html) !== "", "削除の導線を出す");
  assert.ok(html.includes("新しいコンテンツ生成のAPIキー（上書き）"), "上書きであることを入力欄にも書く");
  assert.match(html, /<input[^>]*type="password"[^>]*value=""/, "空の下書きは空のまま（保存値は受け取らない）");
  assert.match(html, /<input[^>]*(?:autoComplete|autocomplete)="off"/, "再表示しない前提なので autocomplete を切る");
  assert.ok(
    html.includes("OpenRouter のコンテンツ生成（画像 / 音声 / BGM）で共有するキーです"),
    "どの provider のキーかと、別管理であることを出す",
  );
  assert.equal(html.includes("画像生成専用のキー"), false, "音声と共有するため画像専用とは書かない");

  // 保存済みでも欄は下書きをそのまま映す（保存値を差し込む経路が無いことを、値の反映で確かめる）
  assert.match(render({ apiKey: DRAFT }), /<input[^>]*type="password"[^>]*value="sk-or-v1-0123456789"/);
});

test("未設定では新規保存だけを出し、削除は出さない", () => {
  const html = render({ keyStored: false });
  assert.ok(html.includes(">保存<"));
  assert.equal(html.includes(">上書き保存<"), false);
  assert.equal(removeButton(html), "", "消す行が無いので削除を出さない");
  assert.ok(html.includes('placeholder="コンテンツ生成のAPIキー"'), "未設定の placeholder");
});

test("runtime が無いときは理由を警告し、入力と操作を無効にする", () => {
  const html = render({ runtimeAvailable: false, apiKey: DRAFT, keyStored: true });
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes("ランタイムが利用できないため"));
  assert.match(html, /<input[^>]*type="password"[^>]*disabled=""/, "入力を disable する");
  // 空入力でも保存は押せないため、下書きを入れて「runtime のせいで押せない」ことを切り分ける
  assert.match(submitButton(html), /disabled=""/, "保存を disable する");
  assert.match(removeButton(html), /disabled=""/, "削除を disable する");
});

test("保存中は入力があっても二重送信させず、空入力では保存できない", () => {
  // busy のときと空入力のときで同じ disabled になるため、どちらも入力あり / なしで切り分ける
  assert.match(submitButton(render({ busy: true, apiKey: DRAFT })), /disabled=""/, "保存中は押せない");
  assert.doesNotMatch(submitButton(render({ busy: false, apiKey: DRAFT })), /disabled=""/, "入力があれば押せる");
  assert.match(submitButton(render({ apiKey: "" })), /disabled=""/, "空では押せない");
});
