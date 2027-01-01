// 入力欄の「＋」メニュー。項目の出し分け・押せない理由・位置と、描画の読み上げ契約を固定する。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerMenu } from "../src/components/composer/ComposerMenu";
import {
  CONTEXT_EMPTY_REASON,
  composerMenuPlacement,
  composerMenuSections,
  type ComposerMenuInput,
  type ComposerMenuKind,
} from "../src/lib/composerMenu";

const base: ComposerMenuInput = {
  skills: { status: "ready", skills: [] },
  inSession: true,
  settings: { contextEmpty: false },
};

const actionOf = (kind: ComposerMenuKind, overrides: Partial<ComposerMenuInput> = {}) => {
  const action = composerMenuSections({ ...base, ...overrides })
    .flat()
    .find((item) => item.kind === kind);
  assert.ok(action, `${kind} が無い`);
  return action;
};

test("会話があれば 5 項目を、入力への追加・コンテキスト・履歴の削除に分けて並べる", () => {
  assert.deepEqual(
    composerMenuSections(base).map((section) => section.map((action) => action.label)),
    [["ファイルを添付", "スキル"], ["コンテキストを圧縮", "コンテキストをクリア"], ["会話履歴をクリア"]],
  );
});

test("未作成の会話では、入力への追加だけを出す", () => {
  assert.deepEqual(
    composerMenuSections({ ...base, inSession: false }).map((section) => section.map((action) => action.kind)),
    [["attach", "skills"]],
  );
});

test("会話履歴のクリアだけを危険な操作とし、履歴が消えることを押す前に示す", () => {
  assert.equal(actionOf("clear-history").danger, true);
  assert.match(actionOf("clear-history").description ?? "", /履歴ごと消して.*元に戻せません/);
  assert.equal(actionOf("reset-context").danger, undefined);
  assert.match(actionOf("reset-context").description ?? "", /履歴は画面に残し/);
});

test("実行中などは会話への操作をすべて止めて理由を出し、添付とスキルは止めない", () => {
  const settings = { busyReason: "実行中のため使えません", contextEmpty: false };
  for (const kind of ["compact", "reset-context", "clear-history"] as const) {
    const action = actionOf(kind, { settings });
    assert.equal(action.disabled, true, kind);
    assert.equal(action.description, "実行中のため使えません", kind);
  }
  assert.equal(actionOf("attach", { settings }).disabled, false);
  assert.equal(actionOf("skills", { settings }).disabled, false);
});

test("コンテキストが空なら圧縮とクリアだけを止め、残っている履歴は消せる", () => {
  const settings = { contextEmpty: true };
  for (const kind of ["compact", "reset-context"] as const) {
    assert.equal(actionOf(kind, { settings }).disabled, true, kind);
    assert.equal(actionOf(kind, { settings }).description, CONTEXT_EMPTY_REASON, kind);
  }
  assert.equal(actionOf("clear-history", { settings }).disabled, false);
});

test("片付け待ちは履歴のクリアだけを止める", () => {
  const overrides = { clearHistoryBlockedReason: "片付けが残っています" };
  assert.equal(actionOf("clear-history", overrides).disabled, true);
  assert.equal(actionOf("clear-history", overrides).description, "片付けが残っています");
  assert.equal(actionOf("compact", overrides).disabled, false);
});

test("スキルは取得先が未定のときだけ止め、取得の失敗は理由を出して開けるままにする", () => {
  assert.equal(actionOf("skills", { skills: { status: "unavailable" } }).disabled, true);
  const failed = actionOf("skills", { skills: { status: "error", message: "503" } });
  assert.equal(failed.disabled, false);
  assert.match(failed.description ?? "", /503/);
  assert.equal(failed.descriptionKind, "disclosure", "singleColumn でも理由を隠さない");
});

test("メニューは「＋」の右端にそろえて上に開き、狭い画面では内側へ寄せる", () => {
  const menu = { width: 320, height: 300 };
  const viewport = { width: 1440, height: 900 };
  assert.deepEqual(composerMenuPlacement({ top: 800, bottom: 832, right: 1000 }, menu, viewport), {
    left: 680,
    top: 496,
  });
  assert.equal(composerMenuPlacement({ top: 800, bottom: 836, right: 280 }, menu, { width: 390, height: 844 }).left, 8);
  const low = composerMenuPlacement({ top: 250, bottom: 286, right: 700 }, menu, { width: 844, height: 320 });
  assert.equal(low.top, 8, "低い画面でも上端を画面の外へ出さない");
});

test("描画: 開閉を示すボタンと、区切り・無効な行を持つメニューを出す", () => {
  const html = renderToStaticMarkup(
    createElement(ComposerMenu, {
      sections: composerMenuSections({ ...base, settings: { contextEmpty: true } }),
      singleColumn: false,
      anchorRef: { current: null },
      onSelect: () => {},
    }),
  );
  assert.match(html, /<button[^>]*aria-haspopup="menu"[^>]*aria-label="追加と会話の操作"/);
  assert.match(html, /aria-expanded="false"/);
  assert.equal(html.match(/role="menuitem"/g)?.length, 5);
  assert.equal(html.match(/role="separator"/g)?.length, 2);
  assert.equal(html.match(/ disabled=""/g)?.length, 2);
});
