// 全画面ピッカーの初期描画。client に DOM テスト基盤が無いため react-dom/server の静的描画で、
// 開いた直後の状態（検索欄が無い = ソフトキーボードが出ない・選択状態・価格・長い名前）を固定する。
// 絞り込みと検索語の判定は lib/selectMenu の純関数テストが担う。

import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { ImageModelPickerDialog } from "../src/components/content-settings/ImageModelPickerDialog";
import type { SelectMenuOption } from "../src/components/SelectMenu";

const LONG_NAME = "Black Forest Labs: FLUX.2 [max] Ultra Photorealistic Edition 2026-12";

const OPTIONS: SelectMenuOption[] = [
  { value: "openrouter/openai/gpt-image-2", label: "GPT Image 2", detail: "$0.04/枚", group: "OpenAI" },
  { value: "openrouter/bfl/flux-2-max", label: LONG_NAME, detail: "$0.07/枚", group: "Black Forest Labs" },
  { value: "openrouter/google/gemini-image", label: "Gemini Image", group: "Google" },
];

const SORT_ITEMS = [
  { value: "vendor", label: "ベンダー" },
  { value: "price", label: "価格" },
] as const;

function render(value = "openrouter/bfl/flux-2-max", options: readonly SelectMenuOption[] = OPTIONS): string {
  return renderToStaticMarkup(
    createElement(ImageModelPickerDialog, {
      options,
      value,
      sort: "vendor",
      sortItems: SORT_ITEMS,
      onChangeSort: () => {},
      onSelect: () => {},
      onClose: () => {},
    }),
  );
}

test("開いた直後は検索欄を出さず、検索は明示的な操作で開始する", () => {
  const html = render();
  assert.equal(html.includes('type="search"'), false);
  assert.match(html, /aria-label="モデルを検索"[^>]*aria-expanded="false"/);
});

test("モデル名と価格を行に出し、価格が無いモデルは副表示を出さない", () => {
  const html = render();
  assert.ok(html.includes("GPT Image 2"));
  assert.ok(html.includes("$0.04/枚"));
  assert.ok(html.includes("$0.07/枚"));
  assert.ok(html.includes("Gemini Image"));
  assert.equal(html.includes("--"), false, "価格不明を行に出さない");
});

test("現在の選択だけを選択状態にする", () => {
  const html = render();
  assert.equal(html.match(/aria-selected="true"/g)?.length, 1);
  assert.match(html, /aria-selected="true"[^>]*>[\s\S]*?FLUX\.2/);
});

test("長いモデル名を行へ全文で入れる", () => {
  assert.ok(render().includes(LONG_NAME));
});

test("Tab で入れる行は選択中の 1 行だけで、他の行は矢印キーで動く", () => {
  const html = render();
  assert.equal(html.match(/tabindex="0"/g)?.length, 1);
  assert.match(html, /aria-selected="true" tabindex="0"/);
  assert.equal(html.match(/role="option"/g)?.length, 3);
});

test("選択中の行が一覧に無いときは先頭の行から入れる", () => {
  const html = render("openrouter/not/in-list");
  assert.equal(html.match(/tabindex="0"/g)?.length, 1);
  assert.match(html, /aria-selected="false" tabindex="0"[^>]*>[\s\S]*?GPT Image 2/);
});

test("並び順の切替とベンダーの見出しを出し、閉じる導線を持つ", () => {
  const html = render();
  assert.ok(html.includes('aria-label="モデルの並び順"'));
  assert.match(html, /aria-pressed="true"[^>]*>ベンダー</);
  assert.ok(html.includes("Black Forest Labs"));
  assert.match(html, /aria-label="閉じる"/);
});

test("選択肢が無いときは該当なしを伝える", () => {
  assert.match(render("", []), /role="status"[^>]*>\s*該当する項目がありません。/);
});
