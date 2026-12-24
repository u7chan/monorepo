// 左バーの会話スペースの切替。押下・焦点の移動・見た目はブラウザの受入で確認する。

import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { Sidebar } from "../src/components/Sidebar";
import type { SidebarMode } from "../src/lib/settingsNav";
import { spaceSwitchConfirmRequest } from "../src/lib/spaceSettings";

const SPACES = [
  { id: "default", name: "既定", createdAt: 0 },
  { id: "space-demo", name: "デモ", createdAt: 0 },
];

function renderSidebar(spaceId: string, mode: SidebarMode = "nav"): string {
  return renderToStaticMarkup(
    createElement(Sidebar, {
      spaces: SPACES,
      spaceId,
      onSelectSpace: () => {},
      mode,
      onSelectMode: () => {},
      activeSettingsSection: "agents",
      notificationsFailed: false,
      sessions: [],
      sessionId: "",
      agents: [],
      newChat: () => {},
      selectSession: () => {},
      renameSession: () => {},
      handoffSession: () => {},
      forkSession: () => {},
      deleteSession: () => {},
      togglePinned: () => {},
      onOpenSettingsSection: () => {},
    }),
  );
}

const options = (html: string) =>
  [...html.matchAll(/<button[^>]*role="option"[^>]*>.*?<\/button>/g)].map(([markup]) => ({
    name: markup.replace(/<[^>]*>/g, ""),
    selected: markup.includes('aria-selected="true"'),
  }));

test("会話スペースの切替は現在の名前を読み上げ、全スペースから選択中の 1 つを示す", () => {
  const html = renderSidebar("space-demo");
  assert.match(html, /<button[^>]*aria-label="会話スペース: デモ"/);
  assert.deepEqual(options(html), [
    { name: "既定", selected: false },
    { name: "デモ", selected: true },
  ]);
  assert.ok(html.includes("会話スペースを管理"), "作成・改名・削除への導線が無い");
});

test("設定は全スペースで共通なので、settings モードでは切替を出さない", () => {
  const html = renderSidebar("space-demo", "settings");
  assert.ok(!html.includes('aria-label="会話スペース: デモ"'));
  assert.deepEqual(options(html), []);
});

test("一覧の見出しと空の文言は、既定スペースと追加スペースで同じになる", () => {
  for (const html of [renderSidebar("default"), renderSidebar("space-demo")]) {
    assert.ok(html.includes("Chats"));
    assert.ok(html.includes("会話はまだありません"));
  }
});

test("切替の確認は、切り替え先と消えるもの・残るものを示す", () => {
  const request = spaceSwitchConfirmRequest({ id: "space-demo", name: "デモ", createdAt: 0 });
  assert.equal(request.subject?.value, "デモ");
  assert.match(request.body?.join("") ?? "", /入力中の内容と未送信の添付は破棄/);
  assert.match(request.body?.join("") ?? "", /会話は残り/);
});
