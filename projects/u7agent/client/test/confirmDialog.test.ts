// 共通の確認ダイアログ。文言は各 lib の純関数、見た目はここ (静的描画) で固定する。
// 開閉・焦点・Escape はブラウザで確認する (docs/testing.md の GUI の最小受入)。
// ネイティブ呼び出しの禁止は .oxlintrc.json の no-restricted-globals / no-restricted-properties が
// 構文で見る (文字列・コメント中の紛らわしい記述を誤検出しない)。
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { ConfirmDialog } from "../src/components/ConfirmDialog";
import {
  confirmTargetUnchanged,
  renameInputValue,
  type ConfirmRequest,
  type PromptRequest,
} from "../src/lib/confirmDialog";

const longTitle = "決済画面の検証".repeat(12);

const confirmRequest: ConfirmRequest = {
  kind: "confirm",
  title: "サービスを起動",
  body: ["他会話のサービスを停止して、この会話のサービスを起動します。"],
  subject: { label: "停止する会話", value: longTitle },
  code: { label: "起動コマンド", value: "pnpm dev" },
  notes: ["エージェントが実行中です。"],
  confirmLabel: "停止して起動",
};

test("確認は見出し・対象の行・等幅の行・補足・ボタンを出す", () => {
  const html = renderToStaticMarkup(
    createElement(ConfirmDialog, { request: confirmRequest, onConfirm: () => {}, onCancel: () => {} }),
  );

  assert.match(html, /<dialog[^>]*aria-modal="true"[^>]*aria-label="サービスを起動"/);
  assert.ok(html.includes("停止する会話"), "対象の行のラベルが無い");
  // 長い対象名は 2 行で clamp し、全文は title 属性で読める
  assert.match(html, /class="[^"]*line-clamp-2[^"]*"[^>]*title="決済画面の検証/);
  assert.ok(html.includes("<code"), "起動コマンドを等幅で出していない");
  assert.ok(html.includes("pnpm dev"));
  assert.ok(html.includes("エージェントが実行中です。"), "補足が無い");
  assert.match(html, />キャンセル</);
  assert.match(html, />停止して起動</);
  // 確認型のヘッダーはタイトルだけで、閉じるはフッターのキャンセルに任せる
  assert.equal(html.includes('aria-label="閉じる"'), false, "確認のヘッダーに閉じるを置かない");
});

test("対象の一覧: 名前と状態を並べ、省略した件数を最後に出す", () => {
  const request: ConfirmRequest = {
    ...confirmRequest,
    targets: {
      items: [
        { label: "portfolio-2026", note: "公開済み" },
        { label: "docs-preview", note: "結果不明" },
      ],
      more: 3,
    },
  };
  const html = renderToStaticMarkup(createElement(ConfirmDialog, { request, onConfirm: () => {}, onCancel: () => {} }));

  assert.match(html, /<ul[^>]*divide-y/);
  assert.ok(html.includes("portfolio-2026"));
  assert.ok(html.includes("公開済み"));
  assert.ok(html.includes("docs-preview"));
  assert.ok(html.includes("結果不明"));
  assert.match(html, /ほか 3 件/);
});

test("チェックボックスはラベルと説明を出し、既定の選択状態を反映する", () => {
  const request: ConfirmRequest = {
    ...confirmRequest,
    checkboxes: [
      { id: "delete-files", label: "作業フォルダと添付も削除する", description: "元に戻せません" },
      { id: "checked", label: "最初から選ぶ", defaultChecked: true },
      { id: "disabled", label: "無効", defaultChecked: true, disabled: true },
    ],
  };
  const html = renderToStaticMarkup(createElement(ConfirmDialog, { request, onConfirm: () => {}, onCancel: () => {} }));

  assert.ok(html.includes("作業フォルダと添付も削除する"));
  assert.ok(html.includes("元に戻せません"));
  assert.match(html, /<input[^>]*type="checkbox"[^>]*checked=""/);
  assert.match(html, /<input[^>]*type="checkbox"[^>]*disabled=""/);
});

test("prompt は入力欄に現在値を入れ、ラベルと確定ボタンを持ち、上限を指定すれば maxLength を付ける", () => {
  const request: PromptRequest = {
    kind: "prompt",
    title: "名前を変更",
    subject: { label: "名前を変更するフォルダ", value: "docs" },
    label: "新しい名前",
    defaultValue: "docs",
    maxLength: 200,
    confirmLabel: "名前を変更",
  };
  const html = renderToStaticMarkup(createElement(ConfirmDialog, { request, onConfirm: () => {}, onCancel: () => {} }));

  assert.match(html, /<input[^>]*value="docs"/);
  // SSR は React の属性名 (maxLength) をそのまま出す
  assert.match(html, /<input[^>]*maxLength="200"/);
  assert.ok(html.includes("新しい名前"));
  assert.match(html, />名前を変更</);

  // 上限を指定しない入力（会話タイトルなど）には属性を出さない
  const unlimited = renderToStaticMarkup(
    createElement(ConfirmDialog, {
      request: { ...request, maxLength: undefined },
      onConfirm: () => {},
      onCancel: () => {},
    }),
  );
  assert.doesNotMatch(unlimited, /maxLength/i);
});

test("リネームの入力は取り消し・空・未変更を何もしない扱いにする", () => {
  assert.equal(renameInputValue("新しい名前", "古い名前"), "新しい名前");
  assert.equal(renameInputValue(null, "古い名前"), undefined, "取り消し");
  assert.equal(renameInputValue("", "古い名前"), undefined, "空");
  assert.equal(renameInputValue("古い名前", "古い名前"), undefined, "未変更");
});

// 確認を開いている間に会話が切り替わったら、確定しても後続を実行しない (未確認の別会話へ送らない)。
test("確認の対象が変わっていないかを確定時に見る", () => {
  assert.equal(confirmTargetUnchanged("session-a", "session-a"), true);
  assert.equal(confirmTargetUnchanged("session-a", "session-b"), false, "会話が切り替わった");
  assert.equal(confirmTargetUnchanged("session-a", ""), false, "会話が消えて新規へ落ちた");
});
