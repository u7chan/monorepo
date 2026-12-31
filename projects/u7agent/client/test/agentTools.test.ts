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
  agentToolsView({ tools, toolNames: undefined, githubPublish: true, ...input });
const names = (rows: { name: string }[]) => rows.map((row) => row.name);
const notesOf = (result: ReturnType<typeof view>, name: string) =>
  [...result.usable, ...result.unusable].find((row) => row.name === name)?.notes.join(" ") ?? "";

test("絞っていない会話では、環境の都合で使えないものだけが理由つきで外れる", () => {
  const result = view({});
  assert.deepEqual(names(result.usable), ["read", "bash", "github_pull_request"]);
  assert.deepEqual(names(result.unusable), ["generate_image"]);
  assert.match(notesOf(result, "generate_image"), /キーが未設定/);
  assert.doesNotMatch(notesOf(result, "generate_image"), /チェック/);
});

test("絞っていない / すべてオフ / 一部だけを区別する", () => {
  const texts = [undefined, [], ["read"]].map((toolNames) => view({ toolNames }).allowance);
  assert.equal(new Set(texts).size, 3);
  assert.deepEqual(names(view({ toolNames: [] }).usable), []);
});

test("会話の値で判定し、今の定義との違いは注記にする", () => {
  const result = view({ toolNames: ["read"], current: { toolNames: ["bash"] } });
  assert.deepEqual(names(result.usable), ["read"]);
  assert.match(notesOf(result, "bash"), /今のエージェント設定ではオン.*新しい会話/);
  assert.match(notesOf(result, "read"), /今のエージェント設定ではオフ.*この会話では使えます/);
  assert.equal(notesOf(result, "github_pull_request"), "");
  assert.match(result.notice ?? "", /（read、bash）.*始めた時点/);
});

test("今の定義ではオンでも、環境の都合で使えないツールを新しい会話で使えるとは言わない", () => {
  const note = notesOf(view({ toolNames: ["read"], current: {} }), "generate_image");
  assert.match(note, /キーが未設定/);
  assert.doesNotMatch(note, /新しい会話から使えます/);
});

test("定義が同じ会話と、これから始める会話には違いを出さない", () => {
  assert.equal(view({ toolNames: ["read"], current: { toolNames: ["read"] } }).notice, undefined);
  assert.equal(view({ toolNames: ["read"] }).notice, undefined);
});

test("エージェントが一覧から消えても、会話が保持している内容を出す", () => {
  const result = view({ toolNames: ["read", "old_tool"], current: null });
  assert.deepEqual(names(result.usable), ["read"]);
  assert.deepEqual(result.missing, ["old_tool"]);
  assert.match(result.notice ?? "", /今の一覧にありません/);
});

test("PR 作成は、設定で無効なら使えず、会話でオフなら使える側に手順を添える", () => {
  const disabled = view({ githubPublish: undefined });
  assert.ok(names(disabled.unusable).includes("github_pull_request"));
  assert.match(notesOf(disabled, "github_pull_request"), /\/settings\/github/);
  const off = view({ githubPublish: false });
  assert.ok(names(off.usable).includes("github_pull_request"));
  assert.match(notesOf(off, "github_pull_request"), /この会話ではオフ/);
});
