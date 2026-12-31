import assert from "node:assert/strict";
import test from "node:test";
import { agentToolsView, type AgentToolsInput } from "../src/lib/agentTools";
import type { ToolCatalogEntry } from "../src/types";

const tool = (name: string, reason?: ToolCatalogEntry["reason"]): ToolCatalogEntry => ({
  name,
  description: `${name} の説明`,
  group: "app",
  available: reason === undefined,
  ...(reason === undefined ? {} : { reason }),
});
const tools = [tool("read"), tool("bash"), tool("generate_image", "no_key"), tool("github_pull_request")];
const view = (input: Partial<AgentToolsInput>) =>
  agentToolsView({ tools, toolNames: undefined, githubPublishAvailable: true, githubPublish: true, ...input });
const names = (rows: { name: string }[]) => rows.map((row) => row.name);
const rowOf = (result: ReturnType<typeof view>, name: string) =>
  [...result.usable, ...result.unusable].find((row) => row.name === name);

test("絞っていない会話では、環境の都合で使えないものだけが理由つきで外れる", () => {
  const result = view({});
  assert.deepEqual(names(result.usable), ["read", "bash", "github_pull_request"]);
  assert.deepEqual(names(result.unusable), ["generate_image"]);
  assert.match(rowOf(result, "generate_image")?.note ?? "", /キーが未設定/);
  assert.doesNotMatch(rowOf(result, "generate_image")?.note ?? "", /チェック/);
});

test("絞っていない / すべてオフ / 一部だけを区別する", () => {
  const texts = [undefined, [], ["read"]].map((toolNames) => view({ toolNames }).allowance);
  assert.equal(new Set(texts).size, 3);
  assert.deepEqual(names(view({ toolNames: [] }).usable), []);
});

test("会話の値で判定し、今の定義で変わったツールを各グループの先頭に出す", () => {
  const result = view({
    toolNames: ["read", "bash"],
    current: { toolNames: ["read", "github_pull_request"] },
  });
  assert.deepEqual(names(result.usable), ["bash", "read"]);
  assert.deepEqual(names(result.unusable), ["github_pull_request", "generate_image"]);
  assert.equal(rowOf(result, "bash")?.change, "off");
  assert.equal(rowOf(result, "github_pull_request")?.change, "on");
  assert.equal(rowOf(result, "read")?.change, undefined);
  assert.equal(result.changedCount, 2);
});

test("今の定義ではオンでも、環境や設定の都合で使えないツールには理由を残す", () => {
  const result = view({ toolNames: ["read"], current: {}, githubPublishAvailable: false, githubPublish: undefined });
  assert.match(rowOf(result, "generate_image")?.note ?? "", /キーが未設定/);
  assert.equal(rowOf(result, "github_pull_request")?.change, "on");
  assert.match(rowOf(result, "github_pull_request")?.note ?? "", /\/settings\/github/);
});

test("定義が同じ会話と、これから始める会話には違いを出さない", () => {
  assert.equal(view({ toolNames: ["read"], current: { toolNames: ["read"] } }).changedCount, 0);
  assert.equal(view({ toolNames: ["read"] }).changedCount, 0);
  assert.equal(view({ toolNames: ["read"] }).agentMissing, false);
});

test("エージェントが一覧から消えても、会話が保持している内容を出す", () => {
  const result = view({ toolNames: ["read", "old_tool"], current: null });
  assert.deepEqual(names(result.usable), ["read"]);
  assert.deepEqual(result.missing, ["old_tool"]);
  assert.equal(result.agentMissing, true);
  assert.equal(result.changedCount, 0);
});

test("PR 作成は、設定で無効なら使えず、会話でオフなら使える側に手順を添える", () => {
  const disabled = view({ githubPublishAvailable: false, githubPublish: undefined });
  assert.ok(names(disabled.unusable).includes("github_pull_request"));
  assert.match(rowOf(disabled, "github_pull_request")?.note ?? "", /\/settings\/github/);
  const off = view({ githubPublish: false });
  assert.ok(names(off.usable).includes("github_pull_request"));
  assert.match(rowOf(off, "github_pull_request")?.note ?? "", /GitHub アイコン/);
});
