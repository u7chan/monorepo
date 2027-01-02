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
  assert.ok(inSession.replaceAll("<!-- -->", "").includes("使える 1 / 全 2"));
  // 会話の定義が届く前は、絞っていない会話に見せない
  const loading = renderToStaticMarkup(
    createElement(AgentField, { ...props, sessionAgent: { id: "", name: "保存時の名前" } }),
  );
  assert.ok(loading.includes("読み込んでいます"));
  assert.ok(!loading.includes("/ 全 "));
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

test("空の会話に未反映の設定があれば反映でき、実行中は理由を出して押せなくする", () => {
  const render = (applyDisabledReason?: string) =>
    renderToStaticMarkup(
      createElement(AgentField, {
        agents,
        agentId: "1",
        singleColumn: false,
        onChangeAgent: () => {},
        toolCatalog: tools,
        githubPublishAvailable: false,
        githubPublish: undefined,
        sessionAgent: { id: "1", name: "保存時の名前", toolNames: ["read"], settable: true },
        applyDisabledReason,
      }),
    );
  const button = (html: string) => html.match(/<button[^>]*>最新の設定を反映<\/button>/)?.[0] ?? "";
  assert.ok(button(render()));
  assert.doesNotMatch(button(render()), / disabled=/);
  const busy = render("実行中のため使えません");
  assert.match(button(busy), / disabled=/);
  const reasonId = button(busy).match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(reasonId && busy.includes(`id="${reasonId}"`));
  assert.ok(busy.includes("実行中のため使えません"));
});

test("singleColumn ではツールの面を閉じた状態で始め、ポップオーバーを置かない", () => {
  const html = renderToStaticMarkup(
    createElement(AgentField, {
      agents,
      agentId: "1",
      singleColumn: true,
      onChangeAgent: () => {},
      toolCatalog: tools,
      githubPublishAvailable: false,
      githubPublish: undefined,
      sessionAgent: { id: "1", name: "保存時の名前", toolNames: ["read"] },
    }),
  );
  const trigger = html.match(/<button[^>]*aria-haspopup="dialog"[^>]*>/)?.[0] ?? "";
  assert.match(trigger, /aria-expanded="false"/);
  assert.doesNotMatch(trigger, /popovertarget/i);
  assert.ok(!html.includes("/ 全 "));
});
