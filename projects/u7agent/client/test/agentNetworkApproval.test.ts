import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentNetworkApprovalField } from "../src/components/agent-settings/AgentNetworkApprovalField";
import type { Health } from "../src/types";

const render = (policy: Health["networkPolicy"]) =>
  renderToStaticMarkup(createElement(AgentNetworkApprovalField, { policy, value: "ask", onChange: () => {} }));

test("外部通信の初期値は環境が確認のときだけ選べ、固定の環境では実効値を示す", () => {
  assert.match(render("ask"), /外部通信の初期値/);
  for (const [policy, text] of [
    ["allow", /常に許可/],
    ["deny", /常に遮断/],
  ] as const) {
    assert.match(render(policy), text);
    assert.doesNotMatch(render(policy), /<button|外部通信の初期値/);
  }
  assert.doesNotMatch(render(undefined), /<button/, "取得前は選ばせない");
});
