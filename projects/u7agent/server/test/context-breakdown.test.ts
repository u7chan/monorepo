// 文脈の内訳の検証。区分の分け方・合計への合わせ込み・文面のマスク・合計が不明なときの扱いを固定する。
import assert from "node:assert/strict";
import test from "node:test";
import { createBffApp } from "../src/app";
import { estimateTextTokens, projectContextBreakdown } from "../src/context-breakdown";
import type { PiSessionLike } from "../src/pi-runtime";
import { createSecretMasker } from "../src/redact";
import type { ContextBreakdown, ContextBreakdownGroup } from "../src/schema";
import { asPiBff, createStubPi } from "./stub-pi";

const SKILLS = `<skills>
Use the read tool.

<available_skills>
  <skill>
    <name>serve</name>
    <description>アプリを起動する</description>
  </skill>
  <skill>
    <name>xlsx</name>
    <description>ブックを作る</description>
  </skill>
</available_skills>
</skills>`;

const system = {
  role: "system",
  content: "",
  sections: {
    preamble: "You are an agent.",
    rules: "<rules>\n- Be concise\n</rules>",
    addendum: "<addendum>\nkey is secret-value-123\n</addendum>",
    skills: SKILLS,
  },
  toolsAdded: [
    { name: "read", description: "Read a file", parameters: { type: "object", properties: {} } },
    { name: "bash", description: "Run a command in the sandbox", parameters: { type: "object", properties: {} } },
  ],
  timestamp: 1,
};

function project(messages: unknown[], tokens: number | null = 10_000): ContextBreakdown {
  const session = {
    messages,
    getContextUsage: () => ({ tokens, contextWindow: 100_000, percent: tokens === null ? null : tokens / 1000 }),
  } as unknown as PiSessionLike;
  return projectContextBreakdown(session, createSecretMasker(["secret-value-123"]));
}

const group = (breakdown: ContextBreakdown, id: ContextBreakdownGroup["id"]): ContextBreakdownGroup => {
  const found = breakdown.groups.find((candidate) => candidate.id === id);
  assert.ok(found, id);
  return found;
};
const total = (breakdown: ContextBreakdown): number => breakdown.groups.reduce((sum, item) => sum + item.tokens, 0);

test("区分の和は、分かっている合計に一致する", () => {
  const messages = [system, { role: "user", content: "調べて" }];
  assert.ok(Math.abs(total(project(messages)) - 10_000) < 0.001);
  assert.ok(Math.abs(total(project(messages, 20_000)) - 20_000) < 0.001);
});

test("圧縮の直後は合計が不明でも、推定の内訳を返す", () => {
  const breakdown = project([system, { role: "compactionSummary", summary: "これまでの要約" }], null);
  assert.equal(breakdown.context?.tokens, null);
  assert.ok(total(breakdown) > 0);
  assert.deepEqual(
    group(breakdown, "conversation").items.map((item) => item.label),
    ["圧縮の要約"],
  );
});

test("Skill の索引はシステムプロンプトから分け、Skill ごとに文面を返す", () => {
  const breakdown = project([system]);
  const skills = group(breakdown, "skills");
  assert.equal(skills.count, 2, "前置きは個数に数えない");
  assert.deepEqual(
    skills.items.map((item) => item.label),
    ["serve", "xlsx", "共通の前置き"],
  );
  assert.ok(skills.items[1]?.text?.includes("ブックを作る"));
  assert.ok(!skills.items[2]?.text?.includes("ブックを作る"));
  assert.ok(group(breakdown, "system").items.every((item) => !item.text?.includes("ブックを作る")));
});

test("途中で変わったセクションとツールは、現在の内容を返す", () => {
  const update = {
    role: "system",
    content: "",
    sections: { rules: "<rules>\n- Be thorough\n</rules>", skills: null },
    toolsRemoved: [{ name: "bash" }],
    timestamp: 2,
  };
  const breakdown = project([system, update]);
  assert.ok(group(breakdown, "system").items.some((item) => item.text?.includes("Be thorough")));
  assert.ok(group(breakdown, "system").items.every((item) => !item.text?.includes("Be concise")));
  assert.equal(group(breakdown, "skills").count, 0);
  assert.deepEqual(
    group(breakdown, "tools").items.map((item) => item.label),
    ["read"],
  );
});

test("文面の秘密情報はマスクする", () => {
  const body = JSON.stringify(project([system]));
  assert.equal(body.includes("secret-value-123"), false);
  assert.ok(body.includes("[REDACTED]"));
});

test("ツールの実行結果は会話と分け、多い順にまとめて文面を付けない", () => {
  const result = (toolName: string, length: number) => ({
    role: "toolResult",
    toolName,
    content: [{ type: "text", text: "a".repeat(length) }],
  });
  const breakdown = project([
    { role: "user", content: "調べて" },
    { role: "assistant", content: [{ type: "text", text: "はい" }] },
    ...["a", "b", "c", "d", "e", "f", "g"].map((name, index) => result(name, 1000 - index * 100)),
    result("g", 2000),
  ]);
  const results = group(breakdown, "toolResults");
  assert.deepEqual(
    results.items.map((item) => item.label),
    ["g", "a", "b", "c", "d", "ほか 2 個"],
  );
  assert.ok(results.items.every((item) => item.text === undefined));
  assert.deepEqual(
    group(breakdown, "conversation").items.map((item) => item.label),
    ["あなたの発言", "応答・思考・ツールの呼び出し"],
  );
});

test("同じ文字数なら日本語を英語より多く見積もる", () => {
  assert.ok(estimateTextTokens("あ".repeat(100)) > estimateTextTokens("a".repeat(100)) * 2);
});

test("GET /api/sessions/:id/context は未送信の会話でも返し、無い会話は 404", async () => {
  const pi = createStubPi();
  const { app, store, close } = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: asPiBff(pi) });
  try {
    const record = await store.create();
    const response = await app.request(`/api/sessions/${record.id}/context`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as ContextBreakdown;
    assert.equal(body.groups.length, 5);
    assert.equal(total(body), 0);
    assert.equal((await app.request("/api/sessions/unknown/context")).status, 404);
  } finally {
    await close();
  }
});
