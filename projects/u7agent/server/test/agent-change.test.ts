// 文脈が空の間のエージェント交代。同じ SDK セッションを作り直し、履歴・モデル / Effort を保つ。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createAgentCatalog } from "../src/agents";
import { createBffApp } from "../src/app";
import { CONTEXT_RESET_CUSTOM_TYPE } from "../src/pi-runtime";
import type { SandboxCopyClient, SandboxWorkspaceClient } from "../src/sandbox/client";
import type { SessionRecord } from "../src/sessions";
import { SessionStore } from "../src/sessions";
import { entriesOf } from "../src/session-record-writes";
import {
  ASSISTANT_AGENT_FIELD,
  SessionFileWriter,
  sessionHeaderOf,
  sessionJsonlPath,
  type SessionEntryLike,
} from "../src/session-store";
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

function historyAgents(store: SessionStore, record: SessionRecord, query: { before?: string; limit?: number } = {}) {
  const result = store.history(record, query);
  assert.ok(result.ok);
  return result.page.items.flatMap((item) =>
    item.kind === "message" && item.role === "assistant" ? [item.agent] : [],
  );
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
const copySandbox: SandboxCopyClient = {
  copyDirectory: async (_from: string, to: string) => ({ path: to }),
};

async function createPersistentFixture() {
  const storeDir = await mkdtemp(join(tmpdir(), "u7agent-agent-change-"));
  const catalog = createAgentCatalog();
  const other = catalog.createAgent({ name: "別のエージェント", systemPrompt: "別のエージェントの本文" });
  const pi = createStubPi();
  const open = async () => {
    const store = new SessionStore({
      pi,
      catalog,
      storeDir,
      workspace,
      copySandbox,
      capabilities: { getCapabilities: async () => ["no-follow-parents-v1", "copy-dir-v1"] },
      rootCwd: "/tmp/project",
    });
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
  const firstAgent = { id: record.agentId, name: record.agent.name };
  const nextAgent = { id: other.id, name: other.name };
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
  assert.deepEqual(historyAgents(store, record), [firstAgent]);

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
  assert.deepEqual(historyAgents(store, record), [firstAgent, nextAgent]);
  const newest = store.history(record, { limit: 2 });
  assert.ok(newest.ok && newest.page.nextCursor);
  assert.deepEqual(historyAgents(store, record, { limit: 2, before: newest.page.nextCursor }), [firstAgent]);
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
  const firstAgent = { id: record.agentId, name: record.agent.name };
  const nextAgent = { id: other.id, name: other.name };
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
  assert.deepEqual(historyAgents(restarted, restored), [firstAgent]);

  const createsBeforeSend = pi.createInputs.length;
  await runTurn(restarted, restored, "再起動後の質問");
  assert.equal(pi.createInputs.length, createsBeforeSend, "送信では SDK を作り直さない");
  const forkAgent = restarted.catalog.createAgent({ name: "分岐先" });
  const child = await restarted.fork(restored, { agentId: forkAgent.id });
  assert.deepEqual(historyAgents(restarted, child), [firstAgent, nextAgent]);
  assert.deepEqual(restarted.payload(child).messages.at(-1)?.agent, nextAgent);
  await restarted.close();
});

test("旧形式の応答は応答者を特定できる文脈だけ補い、次のリセット後もその表示を保つ", async (t) => {
  const { store, record, other, open, storeDir } = await createPersistentFixture();
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const firstAgentId = record.agentId;
  const nextAgent = { id: other.id, name: other.name };
  await runTurn(store, record, "最初の質問");
  await store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: SPACE,
  });
  await store.changeAgent(record, { agentId: other.id, expectSpaceId: SPACE });
  await runTurn(store, record, "二つ目の質問");
  await store.close();

  const path = sessionJsonlPath(record.id, storeDir);
  const oldEntries = (await readFile(path, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => {
      const entry = JSON.parse(line) as SessionEntryLike;
      delete entry[ASSISTANT_AGENT_FIELD];
      if (entry.customType === CONTEXT_RESET_CUSTOM_TYPE) entry.data = { at: 1 };
      return JSON.stringify(entry);
    });
  await writeFile(path, `${oldEntries.join("\n")}\n`);

  const reopened = await open();
  const restored = await reopened.resolve(record.id);
  assert.ok(restored);
  assert.deepEqual(historyAgents(reopened, restored), [undefined, nextAgent]);
  const child = await reopened.fork(restored, { agentId: firstAgentId });
  assert.deepEqual(reopened.payload(child).messages.at(-1)?.agent, nextAgent);
  assert.deepEqual(historyAgents(reopened, child), [undefined, nextAgent]);
  await reopened.resetContext(restored, {
    expectHistoryTail: reopened.payload(restored).historyTail ?? "",
    expectSpaceId: SPACE,
  });
  await reopened.changeAgent(restored, { agentId: firstAgentId, expectSpaceId: SPACE });
  await reopened.close();

  const restarted = await open();
  const afterReset = await restarted.resolve(record.id);
  assert.ok(afterReset);
  assert.deepEqual(historyAgents(restarted, afterReset), [undefined, nextAgent]);
  const restoredChild = await restarted.resolve(child.id);
  assert.ok(restoredChild);
  assert.deepEqual(historyAgents(restarted, restoredChild), [undefined, nextAgent]);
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

test("先行の交代が終わる前に来た交代と送信は、待たずに 409 になる", async () => {
  const { store, record, pi, other } = await createFixture();
  await runTurn(store, record, "旧の質問");
  await store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: SPACE,
  });
  const original = pi.createSession.bind(pi);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve;
  });
  pi.createSession = (async (input: Parameters<typeof original>[0]) => {
    entered();
    await gate;
    return original(input);
  }) as typeof pi.createSession;

  const first = store.changeAgent(record, { agentId: other.id, expectSpaceId: SPACE });
  await enteredPromise;
  // 先行の交代を待って確定後に受理しない (待つと 200 になり、変更中の拒否にならない)
  await assert.rejects(
    store.changeAgent(record, { agentId: other.id, expectSpaceId: SPACE }),
    (error: { statusCode?: number }) => error.statusCode === 409,
  );
  assert.throws(
    () => store.postMessage(record, "送信"),
    (error: { statusCode?: number }) => error.statusCode === 409,
    "交代中の送信も待たずに 409",
  );
  release();
  await first;
  await store.close();
});

test("同じ ID でも、実行中と文脈ありでは 409 を返す", async () => {
  const { store, record } = await createFixture({ stub: { chunkDelayMs: 150 } });
  store.postMessage(record, "実行中の質問");
  await assert.rejects(
    store.changeAgent(record, { agentId: record.agentId, expectSpaceId: SPACE }),
    (error: { statusCode?: number }) => error.statusCode === 409,
    "実行中は同じ ID でも拒否する",
  );
  await waitFor(() => store.statusOf(record) === "completed", 3000, "run");
  await assert.rejects(
    store.changeAgent(record, { agentId: record.agentId, expectSpaceId: SPACE }),
    (error: { statusCode?: number }) => error.statusCode === 409,
    "文脈が残っていれば同じ ID でも拒否する",
  );
  await store.close();
});

test("展開前に読んだ世代が交代で変わった送信は受理しない", async () => {
  const { store, record, other } = await createFixture();
  await runTurn(store, record, "旧の質問");
  await store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: SPACE,
  });
  const generation = record.agentGeneration;
  await store.changeAgent(record, { agentId: other.id, expectSpaceId: SPACE });

  assert.throws(
    () => store.postMessage(record, "旧スキルを展開した送信", { expectAgentGeneration: generation }),
    (error: { statusCode?: number }) => error.statusCode === 409,
  );
  const result = store.postMessage(record, "新しい送信", {
    expectAgentGeneration: record.agentGeneration,
  });
  assert.equal(result.queued, false);
  await waitFor(() => store.statusOf(record) === "completed", 3000, "run");
  await store.close();
});

test("保存に失敗した交代は、ディスクにもメモリにも新側を残さない", async () => {
  const { store, record, other, open, storeDir } = await createPersistentFixture();
  await runTurn(store, record, "旧の質問");
  await store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: SPACE,
  });
  const previousAgentId = record.agentId;
  const sessionDir = dirname(sessionJsonlPath(record.id, storeDir));
  const backupDir = `${sessionDir}.bak`;
  // ディレクトリの代わりに同名のファイルを置き、root でも meta の mkdir を失敗させる
  await rename(sessionDir, backupDir);
  await writeFile(sessionDir, "");
  try {
    await assert.rejects(
      store.changeAgent(record, { agentId: other.id, expectSpaceId: SPACE }),
      (error: { statusCode?: number }) => error.statusCode === 500,
    );
  } finally {
    await rm(sessionDir, { force: true });
    await rename(backupDir, sessionDir);
  }
  assert.equal(record.agentId, previousAgentId, "メモリは旧側のまま");
  assert.equal(store.payload(record).agent?.id, previousAgentId);
  assert.equal(store.list()[0]?.agentName, record.agent.name, "一覧の射影も旧側のまま");

  // 書き込み権限が戻った後の改名・通知は、過去の保存失敗を理由に 500 にしない
  assert.deepEqual(await store.setTitle(record.id, "復旧後の名前"), { title: "復旧後の名前", sessionId: record.id });
  assert.deepEqual(await store.setNotify(record.id, true), { sessionId: record.id, notify: true });
  await store.close();

  const restarted = await open();
  const restored = await restarted.resolve(record.id);
  assert.ok(restored);
  assert.equal(restored.agentId, previousAgentId, "再起動後も旧側");
  assert.equal(restored.title, "復旧後の名前", "復旧後の改名が保存されている");
  assert.equal(restored.notify, true, "復旧後の通知変更が保存されている");
  await restarted.close();
});

test("JSONL の保存エラーが残っていても、交代は meta の確定だけで成功する", async () => {
  const { store, record, other, open, storeDir } = await createPersistentFixture();
  await runTurn(store, record, "旧の質問");
  await store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: SPACE,
  });
  // 既存の JSONL の末尾から追記を始める writer に差し替え、追記だけを失敗させる
  const entries = entriesOf(record.session);
  const path = sessionJsonlPath(record.id, storeDir);
  const sizeBefore = (await stat(path)).size;
  const failing = new SessionFileWriter(storeDir, record.id, { completeBytes: sizeBefore, entries }, () => {
    throw new Error("disk");
  });
  record.writer = failing;
  const extra: SessionEntryLike = {
    id: "extra-entry",
    parentId: entries.at(-1)?.id,
    timestamp: new Date().toISOString(),
    type: "custom",
    customType: "test",
  };
  await failing.schedule(sessionHeaderOf(record.meta, "/tmp/project"), [...entries, extra]);
  assert.ok(record.writer.error, "writer に以前のエラーが残っている");
  assert.equal((await stat(path)).size, sizeBefore, "追記の失敗で既存の JSONL を切り詰めない");

  const payload = await store.changeAgent(record, { agentId: other.id, expectSpaceId: SPACE });
  assert.equal(payload.agent?.id, other.id, "JSONL のエラーで交代を失敗させない");
  await store.close();

  const restarted = await open();
  const restored = await restarted.resolve(record.id);
  assert.ok(restored);
  assert.equal(restored.agentId, other.id, "meta の確定は再起動後も残る");
  assert.deepEqual(
    historyLabels(restarted, restored),
    ["reset:旧の質問", "reset:スタブの返答です", "context-reset"],
    "既存の履歴も残る",
  );
  await restarted.close();
});

test("API: 交代中に到着した送信はスキル展開の前に 409 になる", async () => {
  const pi = createStubPi();
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: asPiBff(pi) });
  const { app } = bff;
  try {
    const created = (await (await app.request("/api/sessions", jsonPost({}))).json()) as { sessionId: string };
    const base = `/api/sessions/${created.sessionId}`;
    await app.request(`${base}/messages`, jsonPost({ text: "旧の質問" }));
    for (let index = 0; index < 100; index += 1) {
      const payload = (await (await app.request(base)).json()) as { status?: string };
      if (payload.status === "completed") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const payload = (await (await app.request(base)).json()) as Record<string, any>;
    await app.request(`${base}/context/reset`, jsonPost({ historyTail: payload.historyTail }));
    const createdAgent = (await (await app.request("/api/agents", jsonPost({ name: "別のエージェント" }))).json()) as {
      agent: { id: string };
    };

    const original = pi.createSession.bind(pi);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    pi.createSession = (async (input: Parameters<typeof original>[0]) => {
      entered();
      await gate;
      return original(input);
    }) as typeof pi.createSession;

    const switching = app.request(`${base}/agent`, jsonPatch({ agentId: createdAgent.agent.id }));
    await enteredPromise;
    const blocked = await app.request(`${base}/messages`, jsonPost({ text: "交代中の送信" }));
    assert.equal(blocked.status, 409, "展開の前に拒否する");
    release();
    assert.equal((await switching).status, 200);
  } finally {
    await bff.close();
  }
});
