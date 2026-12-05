// 文脈が空の間のエージェント交代。同じ SDK セッションを作り直し、履歴・モデル / Effort を保つ。
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAgentCatalog } from "../src/agents";
import { createBffApp } from "../src/app";
import type { SandboxWorkspaceClient } from "../src/sandbox/client";
import type { SessionRecord } from "../src/sessions";
import { SessionStore } from "../src/sessions";
import { jsonPatch, jsonPost } from "./http-helpers";
import { asPiBff, createStubPi, waitFor, type StubPiOptions } from "./stub-pi";

const SPACE = "default";

async function runTurn(store: SessionStore, record: SessionRecord, text: string): Promise<void> {
  store.postMessage(record, text);
  await waitFor(() => store.statusOf(record) === "completed", 3000, `run: ${text}`);
}

function historyLabels(store: SessionStore, record: SessionRecord): string[] {
  const result = store.history(record, {});
  assert.ok(result.ok);
  return result.page.items.map((item) => (item.kind !== "message" ? item.kind : `${item.context}:${item.text}`));
}

async function createFixture(options: { stub?: StubPiOptions } = {}) {
  const catalog = createAgentCatalog();
  const other = catalog.createAgent({ name: "別のエージェント", systemPrompt: "別のエージェントの本文" });
  const pi = createStubPi({ chunkDelayMs: 10, ...options.stub });
  const store = new SessionStore({ pi, catalog });
  const record = await store.create();
  return { store, record, pi, catalog, other };
}

const workspace = {
  createDir: async (path: string) => ({ path }),
  listFiles: async (path: string) => ({ path: path || ".", entries: [], truncated: false }),
} as unknown as SandboxWorkspaceClient;

async function createPersistentFixture() {
  const storeDir = await mkdtemp(join(tmpdir(), "u7agent-agent-change-"));
  const catalog = createAgentCatalog();
  const other = catalog.createAgent({ name: "別のエージェント", systemPrompt: "別のエージェントの本文" });
  const pi = createStubPi();
  const open = async () => {
    const store = new SessionStore({ pi, catalog, storeDir, workspace, rootCwd: "/tmp/project" });
    await store.init();
    return store;
  };
  const store = await open();
  const record = await store.create();
  return { store, record, storeDir, pi, other, open };
}

test("文脈が残っている間は、同じ会話のままエージェントを交代できない", async () => {
  const { store, record, other } = await createFixture();
  await runTurn(store, record, "旧の質問");
  assert.equal(store.payload(record).agentSettable, false);

  await assert.rejects(
    store.changeAgent(record, { agentId: other.id, expectSpaceId: SPACE }),
    (error: { statusCode?: number }) => error.statusCode === 409,
  );
  assert.equal(record.agentId, store.catalog.builtinAgent().id, "失敗した要求は何も変えない");
  await store.close();
});

test("未知のエージェントは、文脈が空でも 400 で断る", async () => {
  const { store, record } = await createFixture();
  await assert.rejects(
    store.changeAgent(record, { agentId: "missing", expectSpaceId: SPACE }),
    (error: { statusCode?: number }) => error.statusCode === 400,
  );
  await store.close();
});

test("リセット後は履歴とモデル / Effort を保ったまま交代でき、次の送信から新しいスナップショットになる", async () => {
  const { store, record, pi, other } = await createFixture();
  await runTurn(store, record, "旧の質問");
  const model = store.payload(record).model;
  const thinkingLevel = store.payload(record).thinkingLevel;
  await store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: SPACE,
  });

  const before = pi.createInputs.length;
  const entriesBefore = record.session.sessionManager?.getEntries?.().length;
  const payload = await store.changeAgent(record, { agentId: other.id, expectSpaceId: SPACE });

  assert.equal(payload.agent?.id, other.id);
  assert.equal(payload.agent?.name, other.name);
  assert.equal(payload.model, model, "モデルは交代で変わらない");
  assert.equal(payload.thinkingLevel, thinkingLevel, "Effort は交代で変わらない");
  assert.equal(payload.agentSettable, true, "交代直後も選び直せる");
  assert.deepEqual(payload.messages, [], "交代しても文脈は空のまま");
  assert.deepEqual(historyLabels(store, record), ["reset:旧の質問", "reset:スタブの返答です", "context-reset"]);

  // 同じ SDK セッションではなく、新しいスナップショットで作り直している
  assert.equal(pi.createInputs.length, before + 1);
  const input = pi.createInputs.at(-1);
  assert.ok(input?.promptSnapshot?.agent.includes("別のエージェントの本文"));
  assert.equal(input?.entries?.length, entriesBefore, "リセット境界までの entry をそのまま渡す");

  await runTurn(store, record, "新しい質問");
  assert.deepEqual(
    store.payload(record).messages.map((message) => message.text),
    ["新しい質問", "スタブの返答です"],
  );
  assert.deepEqual(historyLabels(store, record), [
    "reset:旧の質問",
    "reset:スタブの返答です",
    "context-reset",
    "active:新しい質問",
    "active:スタブの返答です",
  ]);
  await store.close();
});

test("同じエージェントを選び直しても SDK を作り直さない", async () => {
  const { store, record, pi } = await createFixture();
  await runTurn(store, record, "旧の質問");
  await store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: SPACE,
  });
  const before = pi.createInputs.length;

  const payload = await store.changeAgent(record, { agentId: record.agentId, expectSpaceId: SPACE });

  assert.equal(payload.agent?.id, record.agentId);
  assert.equal(pi.createInputs.length, before, "同じ ID は no-op");
  await store.close();
});

test("交代後も再起動で新しいスナップショットと空の文脈が復元される", async () => {
  const { store, record, other, open, pi } = await createPersistentFixture();
  await runTurn(store, record, "旧の質問");
  await store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: SPACE,
  });
  await store.changeAgent(record, { agentId: other.id, expectSpaceId: SPACE });
  const model = store.payload(record).model;
  const thinkingLevel = store.payload(record).thinkingLevel;
  await store.close();

  const restarted = await open();
  const restored = await restarted.resolve(record.id);
  assert.ok(restored);
  assert.equal(restored.agentId, other.id);
  assert.ok(restored.promptSnapshot.agent.includes("別のエージェントの本文"));
  assert.equal(restarted.payload(restored).model, model);
  assert.equal(restarted.payload(restored).thinkingLevel, thinkingLevel);
  assert.equal(restarted.payload(restored).agentSettable, true);
  assert.equal(restored.session.messages.length, 0);
  assert.deepEqual(historyLabels(restarted, restored), ["reset:旧の質問", "reset:スタブの返答です", "context-reset"]);

  const createsBeforeSend = pi.createInputs.length;
  await runTurn(restarted, restored, "再起動後の質問");
  assert.equal(pi.createInputs.length, createsBeforeSend, "送信では SDK を作り直さない");
  await restarted.close();
});

test("API: 文脈が空のときだけ交代でき、payload の agentSettable がそれに従う", async () => {
  const pi = createStubPi({ chunkDelayMs: 10 });
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: asPiBff(pi) });
  const { app } = bff;
  try {
    const created = (await (await app.request("/api/sessions", jsonPost({}))).json()) as { sessionId: string };
    const base = `/api/sessions/${created.sessionId}`;
    const payloadOf = async () => (await (await app.request(base)).json()) as Record<string, any>;
    assert.equal((await payloadOf()).agentSettable, true, "作成直後は文脈が空");

    await app.request(`${base}/messages`, jsonPost({ text: "質問" }));
    for (let index = 0; index < 100 && (await payloadOf()).status !== "completed"; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const afterTurn = await payloadOf();
    assert.equal(afterTurn.agentSettable, false, "文脈が残っている間は選び直せない");
    const createdAgent = (await (await app.request("/api/agents", jsonPost({ name: "別のエージェント" }))).json()) as {
      agent: { id: string };
    };
    const agent = createdAgent.agent;
    assert.equal((await app.request(`${base}/agent`, jsonPatch({ agentId: agent.id }))).status, 409);

    assert.equal(
      (await app.request(`${base}/context/reset`, jsonPost({ historyTail: afterTurn.historyTail }))).status,
      200,
    );
    assert.equal((await payloadOf()).agentSettable, true, "リセット直後は選び直せる");
    assert.equal((await app.request(`${base}/agent`, jsonPatch({}))).status, 400);
    assert.equal((await app.request(`${base}/agent`, jsonPatch({ agentId: "missing" }))).status, 400);

    const changed = await app.request(`${base}/agent`, jsonPatch({ agentId: agent.id }));
    assert.equal(changed.status, 200);
    const after = (await changed.json()) as Record<string, any>;
    assert.equal(after.agent?.id, agent.id);
    assert.equal(after.agentSettable, true);
    assert.equal((await payloadOf()).agent?.name, "別のエージェント", "他タブ向けの resync と同じ値");
  } finally {
    await bff.close();
  }
});
