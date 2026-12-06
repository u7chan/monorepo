import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentField } from "../src/components/composer/AgentField";
import { AgentLabel } from "../src/components/composer/AgentLabel";
import type { AgentDef } from "../src/types";

const agents: AgentDef[] = ["ずんだもん", "コードレビュー", "汎用アシスタント"].map((name, i) => ({
  id: String(i),
  name,
  description: "",
  systemPrompt: "",
}));

test("セッション中のエージェント名は読み取り専用で、未作成チャットでは選択できる", () => {
  const label = renderToStaticMarkup(
    createElement(AgentLabel, {
      agents,
      name: "保存時の名前",
      icon: undefined,
      singleColumn: false,
    }),
  );
  assert.ok(label.includes("保存時の名前"));
  for (const interactive of ["<button", "popover=", "aria-haspopup", "role=", "tabindex"]) {
    assert.ok(!label.includes(interactive), interactive);
  }
  const props = { agents, agentId: "1", singleColumn: false, onChangeAgent: () => {} };
  const inSession = renderToStaticMarkup(
    createElement(AgentField, {
      ...props,
      sessionAgent: { id: "1", name: "保存時の名前" },
    }),
  );
  assert.ok(inSession.includes("保存時の名前"));
  // 見出しの「エージェント」は出さない
  assert.ok(!inSession.includes("エージェント"));
  assert.ok(!inSession.includes('aria-haspopup="listbox"'));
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
