import assert from "node:assert/strict";

import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComposerProps } from "../src/components/Composer";
import { ConfirmProvider } from "../src/components/ConfirmProvider";
import { isImeComposing, isImeComposingEnter, shouldSubmitOnEnter, type EnterKeyState } from "../src/lib/composerKeys";
import type { AgentDef } from "../src/types";

// Composer は api/http.ts (location.origin を読む) を辿るため、node では最小の shim を置いてから読み込む
globalThis.location ??= { origin: "http://localhost" } as Location;
const { Composer } = await import("../src/components/Composer");

const enter = (overrides: Partial<EnterKeyState> = {}): EnterKeyState => ({
  key: "Enter",
  shiftKey: false,
  isComposing: false,
  keyCode: 13,
  ...overrides,
});

test("desktop: 通常の Enter は送信する", () => {
  assert.equal(shouldSubmitOnEnter(enter(), "desktop"), true);
});

test("desktop: Shift+Enter は改行に残す", () => {
  assert.equal(shouldSubmitOnEnter(enter({ shiftKey: true }), "desktop"), false);
});

test("desktop: Enter 以外のキーは送信しない", () => {
  assert.equal(shouldSubmitOnEnter(enter({ key: "a" }), "desktop"), false);
});

test("IME: 変換中の Enter (isComposing) は送信しない", () => {
  assert.equal(shouldSubmitOnEnter(enter({ isComposing: true }), "desktop"), false);
  assert.equal(shouldSubmitOnEnter(enter({ isComposing: true }), "portrait"), false);
});

test("IME: 変換確定の Enter は isComposing / keyCode 229 のどちらでも判定できる", () => {
  // ask_user の自由記入 (/ 質問カードの「次へ」) も同じ判定を通す。片方だけ直すと日本語入力の確定で進む
  assert.equal(isImeComposingEnter({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isImeComposingEnter({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isImeComposingEnter({ isComposing: false, keyCode: 13 }), false);
});

test("IME: 合成中かは key を見ない (Enter 以外の判定もこの helper を通す)", () => {
  // 定型プロンプトのチップを外す backspace も同じ helper を使う。key で絞ると、Enter 側の変更で
  // backspace の解除だけが静かに壊れる
  assert.equal(isImeComposing({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isImeComposing({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isImeComposing({ isComposing: false, keyCode: 13 }), false);
});

test("IME: compositionend が先に来た Enter (keyCode 229) も送信しない", () => {
  assert.equal(shouldSubmitOnEnter(enter({ keyCode: 229 }), "desktop"), false);
  assert.equal(shouldSubmitOnEnter(enter({ keyCode: 229 }), "portrait"), false);
});

test("IME: 変換中でない Enter は composition の後に来ても送信できる", () => {
  assert.equal(shouldSubmitOnEnter(enter({ isComposing: false, keyCode: 13 }), "desktop"), true);
});

test("singleColumn: Enter は改行に残し、送信はボタンに任せる", () => {
  for (const mode of ["portrait", "landscape"] as const) {
    assert.equal(shouldSubmitOnEnter(enter(), mode), false, `${mode} の Enter は送信に使わない`);
    assert.equal(shouldSubmitOnEnter(enter({ shiftKey: true }), mode), false, `${mode} の Shift+Enter は改行`);
  }
});

const agent: AgentDef = { id: "general", name: "汎用アシスタント", description: "", systemPrompt: "" };

const props: ComposerProps = {
  activity: "",
  runtimeReady: true,
  sending: false,
  stopVisible: false,
  queueDepth: 0,
  settings: {
    modelOptions: [],
    supportsThinking: false,
    thinkingLevels: [],
    disabled: false,
    changing: false,
    compactDisabled: false,
  },
  agents: [agent],
  agentId: agent.id,
  mode: "desktop",
  attachments: [],
  suggestion: null,
  rootCwd: "/workspace",
  skills: { status: "unavailable" },
  onReloadSkills: () => {},
  onSend: () => {},
  onStop: () => {},
  onAttachFiles: () => {},
  onRemoveAttachment: () => {},
  onClearSuggestion: () => {},
  onChangeModel: () => {},
  onChangeThinkingLevel: () => {},
  onChangeNetworkApproval: () => {},
  onChangeGithubPublish: () => {},
  onChangeAgent: () => {},
};

const render = (overrides: Partial<ComposerProps> = {}): string =>
  renderToStaticMarkup(createElement(ConfirmProvider, null, createElement(Composer, { ...props, ...overrides })));

test("描画: ソフトキーボードの Enter ラベルをモードの動作に合わせる", () => {
  // 属性名は HTML では大文字小文字を区別しない (SSR の文字列は prop 名のまま出る)
  assert.match(render(), /<textarea[^>]*enterkeyhint="send"/i, "desktop は送信キーにする");
  assert.match(render({ mode: "portrait" }), /<textarea[^>]*enterkeyhint="enter"/i, "singleColumn は改行キーにする");
  assert.match(render({ mode: "landscape" }), /<textarea[^>]*enterkeyhint="enter"/i, "landscape も同じ");
});

test("描画: Enter で送信する説明は desktop だけに出す", () => {
  assert.ok(render().includes("Enterで送信"), "desktop は入力欄に送信の説明を出す");
  assert.ok(!render({ mode: "portrait" }).includes("Enterで送信"), "singleColumn は Enter が改行なので出さない");
});
