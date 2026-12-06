// 送信済みメッセージの送り直し。旧枝を表示・履歴から外し、同じ位置から新しい本文で実行する。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBffApp } from "../src/app";
import { createAgentCatalog } from "../src/agents";
import type { SandboxWorkspaceClient } from "../src/sandbox/client";
import type { SessionRecord } from "../src/sessions";
import { SessionStore } from "../src/sessions";
import { sessionJsonlPath } from "../src/session-store";
import { jsonPost } from "./http-helpers";
import { asPiBff, createStubPi, waitFor, type StubPiOptions, type StubSession } from "./stub-pi";

type StoreError = { statusCode?: number; message?: string };

const workspace = {
  createDir: async (path: string) => ({ path }),
  listFiles: async (path: string) => ({ path: path || ".", entries: [], truncated: false }),
} as unknown as SandboxWorkspaceClient;

async function runTurn(store: SessionStore, record: SessionRecord, text: string) {
  const result = store.postMessage(record, text);
  await waitFor(() => store.statusOf(record) === "completed", 3000, `run: ${text}`);
  return result;
}

async function createFixture(options: { stub?: StubPiOptions } = {}) {
  const pi = createStubPi({ chunkDelayMs: 20, ...options.stub });
  const store = new SessionStore({ pi, catalog: createAgentCatalog() });
  const record = await store.create();
  return { store, record, session: pi.sessions[0] as StubSession };
}

async function createPersistentFixture() {
  const storeDir = await mkdtemp(join(tmpdir(), "u7agent-message-rewind-"));
  const pi = createStubPi();
  const catalog = createAgentCatalog();
  const open = async () => {
    const store = new SessionStore({ pi, catalog, storeDir, workspace, rootCwd: "/tmp/project" });
    await store.init();
    return store;
  };
  const store = await open();
  const record = await store.create();
  return { store, record, storeDir, open };
}

function historyLabels(store: SessionStore, record: SessionRecord): string[] {
  const result = store.history(record, {});
  assert.ok(result.ok);
  return result.page.items.map((item) => (item.kind !== "message" ? item.kind : `${item.context}:${item.text}`));
}

function rejectsWith(statusCode: number): (error: StoreError) => boolean {
  return (error) => error.statusCode === statusCode;
}

test("最後の user メッセージを送り直すと、旧ターンが履歴から消えて新しい本文で実行される", async () => {
  const { store, record, session } = await createFixture();
  const first = await runTurn(store, record, "途中送信");
  const generation = record.meta.historyGeneration;

  const result = await store.rewindAndPost(record, first.sendId, "完成版");
  await waitFor(() => store.statusOf(record) === "completed", 3000, "rewind");

  assert.equal(result.queued, false);
  assert.ok(result.sendId);
  assert.notEqual(record.meta.historyGeneration, generation, "履歴の世代が変わる");
  assert.deepEqual(
    store.payload(record).messages.map((message) => message.text),
    ["完成版", "スタブの返答です"],
  );
  assert.deepEqual(historyLabels(store, record), ["active:完成版", "active:スタブの返答です"]);
  assert.ok(
    session.entries.some((entry) => entry.type === "custom" && entry.customType === "u7agent:message-rewind"),
    "巻き戻しの marker を残す",
  );
  assert.ok(
    session.entries.some((entry) => entry.type === "message" && entry.message?.content === "途中送信"),
    "旧 entry は session.jsonl に残る",
  );
  await store.close();
});

test("最後でない送信・存在しない送信・実行中は送り直せない", async () => {
  const { store, record } = await createFixture();
  const first = await runTurn(store, record, "1つ目");
  await assert.rejects(store.rewindAndPost(record, "missing", "置換"), rejectsWith(409));
  await runTurn(store, record, "2つ目");

  await assert.rejects(store.rewindAndPost(record, first.sendId, "置換"), rejectsWith(409));
  assert.deepEqual(historyLabels(store, record), [
    "active:1つ目",
    "active:スタブの返答です",
    "active:2つ目",
    "active:スタブの返答です",
  ]);

  const running = store.postMessage(record, "実行中");
  await assert.rejects(store.rewindAndPost(record, running.sendId, "置換"), rejectsWith(409));
  await waitFor(() => store.statusOf(record) === "completed", 3000, "実行中");
  await store.close();
});

test("保存に失敗した巻き戻しは取り消され、元の枝と世代が残る", async () => {
  const { store, record, storeDir, open } = await createPersistentFixture();
  const first = await runTurn(store, record, "途中送信");
  await store.flush(record);
  const generation = record.meta.historyGeneration;
  const path = sessionJsonlPath(record.id, storeDir);
  // 書込みは symlink を拒む。追記だけを失敗させる
  await rename(path, `${path}.saved`);
  await symlink(`${path}.saved`, path);

  await assert.rejects(store.rewindAndPost(record, first.sendId, "完成版"), rejectsWith(500));

  assert.equal(record.meta.historyGeneration, generation, "世代を戻す");
  assert.deepEqual(
    store.payload(record).messages.map((message) => message.text),
    ["途中送信", "スタブの返答です"],
  );
  assert.deepEqual(historyLabels(store, record), ["active:途中送信", "active:スタブの返答です"]);
  assert.doesNotMatch(await readFile(path, "utf8"), /u7agent:message-rewind/);

  await rm(path);
  await rename(`${path}.saved`, path);
  const result = await store.rewindAndPost(record, first.sendId, "完成版");
  await waitFor(() => store.statusOf(record) === "completed", 3000, "再試行");
  assert.ok(result.sendId);
  await store.close();

  const restarted = await open();
  const restored = await restarted.resolve(record.id);
  assert.ok(restored);
  assert.deepEqual(
    restarted.payload(restored).messages.map((message) => message.text),
    ["完成版", "スタブの返答です"],
  );
  assert.deepEqual(historyLabels(restarted, restored), ["active:完成版", "active:スタブの返答です"]);
  await restarted.close();
});

test("送信開始に失敗した巻き戻しは JSONL から marker を外し、再起動で旧ターンが戻る", async () => {
  const { store, record, storeDir, open } = await createPersistentFixture();
  const first = await runTurn(store, record, "途中送信");
  await store.flush(record);
  const generation = record.meta.historyGeneration;
  const path = sessionJsonlPath(record.id, storeDir);
  const internal = store as unknown as { closing: boolean };
  const persist = store.persist.bind(store);
  let failNextSend = true;
  store.persist = async (target, options = {}) => {
    const failure = await persist(target, options);
    if (failNextSend && options.change !== undefined) {
      failNextSend = false;
      // 保存の後に送信を始めるところで終了要求が届いた状況を作る (postMessage が 503 になる)
      internal.closing = true;
    }
    return failure;
  };

  await assert.rejects(store.rewindAndPost(record, first.sendId, "完成版"), rejectsWith(503));

  assert.equal(record.meta.historyGeneration, generation, "世代を戻す");
  assert.doesNotMatch(await readFile(path, "utf8"), /u7agent:message-rewind/);
  await store.close();

  const restarted = await open();
  const restored = await restarted.resolve(record.id);
  assert.ok(restored);
  assert.deepEqual(
    restarted.payload(restored).messages.map((message) => message.text),
    ["途中送信", "スタブの返答です"],
  );
  assert.deepEqual(historyLabels(restarted, restored), ["active:途中送信", "active:スタブの返答です"]);
  await restarted.close();
});

test("API: replaceSendId で送り直し、resendSendId との同時指定は 400、古い送信は 409", async () => {
  const pi = createStubPi({ chunkDelayMs: 10 });
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: asPiBff(pi) });
  const { app } = bff;
  try {
    const created = (await (await app.request("/api/sessions", jsonPost({}))).json()) as { sessionId: string };
    const base = `/api/sessions/${created.sessionId}`;
    const posted = await app.request(`${base}/messages`, jsonPost({ text: "途中送信" }));
    assert.equal(posted.status, 202);
    const { sendId } = (await posted.json()) as { sendId: string };
    const payloadOf = async () => (await (await app.request(base)).json()) as Record<string, unknown>;
    for (let index = 0; index < 100 && (await payloadOf()).status !== "completed"; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const both = await app.request(
      `${base}/messages`,
      jsonPost({ text: "完成版", resendSendId: sendId, replaceSendId: sendId }),
    );
    assert.equal(both.status, 400);

    const stale = await app.request(`${base}/messages`, jsonPost({ text: "完成版", replaceSendId: "missing" }));
    assert.equal(stale.status, 409);

    const replaced = await app.request(`${base}/messages`, jsonPost({ text: "完成版", replaceSendId: sendId }));
    assert.equal(replaced.status, 202);
    for (let index = 0; index < 100 && (await payloadOf()).status !== "completed"; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const after = await payloadOf();
    assert.deepEqual(
      (after.messages as Array<{ text: string }>).map((message) => message.text),
      ["完成版", "スタブの返答です"],
    );
    const history = (await (await app.request(`${base}/history`)).json()) as {
      items: Array<{ kind: string; text?: string }>;
    };
    assert.deepEqual(
      history.items.map((item) => (item.kind === "message" ? item.text : item.kind)),
      ["完成版", "スタブの返答です"],
    );
  } finally {
    await bff.close();
  }
});
