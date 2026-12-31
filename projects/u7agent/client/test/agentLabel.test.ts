import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentField } from "../src/components/composer/AgentField";
import type { AgentDef } from "../src/types";

const agents: AgentDef[] = ["ずんだもん", "コードレビュー", "汎用アシスタント"].map((name, i) => ({
  id: String(i),
  name,
  description: "",
  systemPrompt: "",
}));

const tools = [
  { name: "read", description: "読む", group: "sandbox" as const, available: true },
  { name: "bash", description: "実行する", group: "sandbox" as const, available: true },
];

test("セッション中のエージェント名は選び直せず使えるツールを出し、未作成チャットでは選択できる", () => {
  const props = {
    agents,
    agentId: "1",
    singleColumn: false,
    onChangeAgent: () => {},
    toolCatalog: tools,
    githubPublishAvailable: false,
    githubPublish: undefined,
  };
  const inSession = renderToStaticMarkup(
    createElement(AgentField, {
      ...props,
      sessionAgent: { id: "1", name: "保存時の名前", toolNames: ["read"] },
    }),
  );
  assert.ok(inSession.includes("保存時の名前"));
  assert.ok(!inSession.includes('aria-haspopup="listbox"'));
  assert.ok(inSession.includes('aria-haspopup="dialog"'));
  // 定義は絞っていないが、会話の値で出す
  assert.ok(inSession.includes('aria-label="使える（1）"'));
  assert.ok(inSession.includes('aria-label="使えない（1）"'));
  // 会話の定義が届く前は、絞っていない会話に見せない
  const loading = renderToStaticMarkup(
    createElement(AgentField, { ...props, sessionAgent: { id: "", name: "保存時の名前" } }),
  );
  assert.ok(loading.includes("読み込んでいます"));
  assert.ok(!loading.includes("使える（"));
  const newChat = renderToStaticMarkup(createElement(AgentField, props));
  assert.ok(newChat.includes('aria-haspopup="listbox"'));
  // 文脈が空のセッションは未作成チャットと同じプルダウンに戻す
  const settable = renderToStaticMarkup(
    createElement(AgentField, {
      ...props,
      sessionAgent: { id: "1", name: "保存時の名前", settable: true },
    }),
  );
  assert.ok(settable.includes('aria-haspopup="listbox"'));
  // プルダウンは定義の一覧を出す (現在値はカタログ側の名前で引く)
  assert.ok(settable.includes("コードレビュー"));
  // カタログから消えたエージェントはプルダウンにできないため、読み取り専用のラベルを残す
  const unknown = renderToStaticMarkup(
    createElement(AgentField, {
      ...props,
      sessionAgent: { id: "unknown", name: "削除済み", settable: true },
    }),
  );
  assert.ok(!unknown.includes('aria-haspopup="listbox"'));
  assert.ok(unknown.includes("削除済み"));
});
