// 文脈のリセット。履歴は残したまま、境界より前をモデルへ渡さないことを stub の SDK で検証する。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBffApp } from "../src/app";
import { createAgentCatalog } from "../src/agents";
import type { SandboxCopyClient, SandboxWorkspaceClient } from "../src/sandbox/client";
import type { SessionRecord } from "../src/sessions";
import { SessionStore } from "../src/sessions";
import { sessionJsonlPath, sessionMetaPath } from "../src/session-store";
import type { TitleSummaryGenerateInput } from "../src/title-summary";
import { jsonPost } from "./http-helpers";
import { asPiBff, createStubPi, waitFor, type StubPiOptions, type StubSession } from "./stub-pi";

type StoreError = { statusCode?: number; message?: string };

const SPACE = "default";

async function runTurn(store: SessionStore, record: SessionRecord, text: string): Promise<void> {
  store.postMessage(record, text);
  await waitFor(() => store.statusOf(record) === "completed", 3000, `run: ${text}`);
}

async function createFixture(options: { stub?: StubPiOptions } = {}) {
  const pi = createStubPi({ chunkDelayMs: 20, ...options.stub });
  const store = new SessionStore({ pi, catalog: createAgentCatalog() });
  const record = await store.create();
  return { store, record, session: pi.sessions[0] as StubSession };
}

const workspace = {
  createDir: async (path: string) => ({ path }),
  listFiles: async (path: string) => ({ path: path || ".", entries: [], truncated: false }),
} as unknown as SandboxWorkspaceClient;
const copySandbox: SandboxCopyClient = {
  copyDirectory: async (_from: string, to: string) => ({ path: to }),
};

async function createPersistentFixture() {
  const storeDir = await mkdtemp(join(tmpdir(), "u7agent-context-reset-"));
  const pi = createStubPi();
  const catalog = createAgentCatalog();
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
  return { store, record, storeDir, open };
}

/** 確認した時点の画面と同じく、いまの payload が載せる末尾を要求に使う */
async function reset(store: SessionStore, record: SessionRecord) {
  return store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: SPACE,
  });
}

function historyLabels(store: SessionStore, record: SessionRecord): string[] {
  const result = store.history(record, {});
  assert.ok(result.ok);
  return result.page.items.map((item) => (item.kind !== "message" ? item.kind : `${item.context}:${item.text}`));
}

function rejectsWith(statusCode: number): (error: StoreError) => boolean {
  return (error) => error.statusCode === statusCode;
}

test("リセットすると context は空になり、履歴には旧メッセージと境界が残る", async () => {
  const { store, record } = await createFixture();
  await runTurn(store, record, "旧の質問");

  const result = await reset(store, record);

  assert.deepEqual(result, { sessionId: record.id, status: "completed" });
  assert.equal(record.session.messages.length, 0, "モデルに渡るメッセージは無い");
  assert.deepEqual(store.payload(record).messages, []);
  assert.equal(store.payload(record).canResetContext, false, "内容が無ければもう押せない");
  assert.deepEqual(historyLabels(store, record), ["reset:旧の質問", "reset:スタブの返答です", "context-reset"]);

  await runTurn(store, record, "新しい質問");
  assert.deepEqual(historyLabels(store, record), [
    "reset:旧の質問",
    "reset:スタブの返答です",
    "context-reset",
    "active:新しい質問",
    "active:スタブの返答です",
  ]);
  assert.deepEqual(
    store.payload(record).messages.map((message) => message.text),
    ["新しい質問", "スタブの返答です"],
  );
  const page = store.history(record, {});
  assert.ok(page.ok);
  assert.equal(page.page.messageCount, 2, "件数はリセット以降だけを数える");
  assert.equal(page.page.summarizedMessageCount, 0);
  assert.equal(store.list()[0].messageCount, 4, "一覧の件数は旧履歴も数える");
  await store.close();
});

test("境界の item は時刻を持ち、複数回のリセットでは最新の境界より前がすべて文脈外になる", async () => {
  const { store, record } = await createFixture();
  await runTurn(store, record, "1つ目");
  await reset(store, record);
  await runTurn(store, record, "2つ目");
  await reset(store, record);

  assert.deepEqual(historyLabels(store, record), [
    "reset:1つ目",
    "reset:スタブの返答です",
    "context-reset",
    "reset:2つ目",
    "reset:スタブの返答です",
    "context-reset",
  ]);
  const result = store.history(record, {});
  assert.ok(result.ok);
  const boundary = result.page.items.find((item) => item.kind === "context-reset");
  assert.equal(typeof (boundary?.kind === "context-reset" ? boundary.at : undefined), "number");
  await store.close();
});

test("リセットより前の圧縮は残るが、いま効いている要約として数えない", async () => {
  const { store, record, session } = await createFixture();
  await runTurn(store, record, "1つ目");
  store.postMessage(record, "2つ目");
  await session.compact({ reason: "threshold", summarizeCount: 1, summary: "旧の要約", tokensBefore: 50_000 });
  await waitFor(() => store.statusOf(record) === "completed", 3000, "2つ目");
  assert.equal(store.payload(record).compactions.length, 1);

  await reset(store, record);

  assert.equal(record.session.messages.length, 0, "旧の要約もモデルに渡らない");
  assert.equal(store.payload(record).compactions.length, 1, "過去の圧縮カードと通算回数は残る");
  const labels = historyLabels(store, record);
  assert.ok(labels.includes("compaction"), "旧の圧縮の区切りは残る");
  assert.ok(
    labels.every((label) => !label.startsWith("summarized:") && !label.startsWith("active:")),
    `リセットより前は文脈外にそろう: ${labels.join(",")}`,
  );

  await runTurn(store, record, "新しい質問");
  store.postMessage(record, "続き");
  await session.compact({ reason: "manual", summarizeCount: 1, summary: "新の要約", tokensBefore: 9_000 });
  await waitFor(() => store.statusOf(record) === "completed", 3000, "続き");
  assert.equal(store.payload(record).compactions.length, 2, "リセットをまたいで通算で数える");
  await store.close();
});

test("実行中・確認後に会話が進んだ・内容が無い・別スペースのときは境界を書かない", async () => {
  const { store, record } = await createFixture();

  await assert.rejects(reset(store, record), rejectsWith(409), "内容が無いときは押せない");

  await runTurn(store, record, "質問");
  const staleTail = store.payload(record).historyTail ?? "";
  await runTurn(store, record, "確認のあとに進んだ会話");
  await assert.rejects(
    store.resetContext(record, { expectHistoryTail: staleTail, expectSpaceId: SPACE }),
    rejectsWith(409),
    "末尾が変わっていれば新しい発言まで文脈外にしない",
  );
  await assert.rejects(
    store.resetContext(record, { expectHistoryTail: store.payload(record).historyTail ?? "", expectSpaceId: "other" }),
    rejectsWith(404),
  );

  store.postMessage(record, "実行中の送信");
  await assert.rejects(reset(store, record), rejectsWith(409), "実行中は押せない");
  await waitFor(() => store.statusOf(record) === "completed", 3000, "実行中の送信");

  assert.equal(
    store.history(record, {}).ok && historyLabels(store, record).includes("context-reset"),
    false,
    "失敗した要求は境界を書かない",
  );
  await store.close();
});

test("リセット直後の再起動でも、境界以降だけが context に復元される", async () => {
  const { store, record, open } = await createPersistentFixture();
  await runTurn(store, record, "旧の質問");
  await reset(store, record);
  await store.close();

  const restarted = await open();
  const restored = await restarted.resolve(record.id);
  assert.ok(restored);
  assert.equal(restored.session.messages.length, 0, "旧の発言は再起動で復活しない");
  assert.deepEqual(historyLabels(restarted, restored), ["reset:旧の質問", "reset:スタブの返答です", "context-reset"]);

  await runTurn(restarted, restored, "新しい質問");
  await restarted.close();

  const again = await open();
  const reopened = await again.resolve(record.id);
  assert.ok(reopened);
  assert.deepEqual(
    reopened.session.messages.map((message) => message.role),
    ["user", "assistant"],
  );
  assert.deepEqual(historyLabels(again, reopened), [
    "reset:旧の質問",
    "reset:スタブの返答です",
    "context-reset",
    "active:新しい質問",
    "active:スタブの返答です",
  ]);
  await again.close();
});

test("保存した session.jsonl には旧履歴が残り、境界は新しい root として追記される", async () => {
  const { store, record, storeDir } = await createPersistentFixture();
  await runTurn(store, record, "旧の質問");
  await reset(store, record);
  await store.flush(record);

  const lines = (await readFile(sessionJsonlPath(record.id, storeDir), "utf8")).trim().split("\n");
  const entries = lines.map((line) => JSON.parse(line) as Record<string, unknown>).slice(1);
  assert.equal(entries.filter((entry) => entry.type === "message").length, 2, "旧履歴は書き直されない");
  const boundary = entries.at(-1);
  assert.equal(boundary?.type, "custom");
  assert.equal(boundary?.parentId, null);
  await store.close();
});

test("リセット後でも、履歴のクリアは消すものがあるものとして実行できる", async () => {
  const { store, record } = await createPersistentFixture();
  await runTurn(store, record, "旧の質問");
  await reset(store, record);

  const result = await store.clearHistory(record.id, {
    expectHistoryGeneration: "",
    expectSpaceId: SPACE,
  });

  assert.equal(result?.changed, true);
  await store.close();
});

test("未要約の会話は旧依頼を要約の材料から外し、次の依頼を表示中のタイトルとは別に採る", async () => {
  const { store, record } = await createFixture();
  await runTurn(store, record, "旧の依頼");
  assert.equal(record.titleRequest, "旧の依頼");

  await reset(store, record);
  assert.equal(record.titleRequest, undefined, "旧依頼は材料から外れる");
  assert.equal(record.title, "旧の依頼", "リセットの操作ではタイトルを変えない");
  assert.equal(record.meta.titleRequestStale, true);

  await runTurn(store, record, "新しい依頼");
  assert.equal(record.titleRequest, "新しい依頼");
  assert.equal(record.title, "旧の依頼", "後続の要約が成功するまで表示は変わらない");
  assert.equal(record.meta.titleRequestStale, undefined);
  await store.close();
});

test("要約を試行済みの会話は、1 会話 1 試行の規則のまま材料にも触れない", async () => {
  const { store, record } = await createFixture();
  await runTurn(store, record, "旧の依頼");
  record.titleAttempt = { runId: record.run?.id ?? "run", at: 1, state: "failed", trigger: "auto", generation: 1 };

  await reset(store, record);

  assert.equal(record.titleRequest, "旧の依頼");
  assert.equal(record.meta.titleRequestStale, undefined);
  await store.close();
});

test("API: 確認時点の末尾を載せて境界を書き、body が無ければ 400、古い末尾は 409", async () => {
  const pi = createStubPi({ chunkDelayMs: 10 });
  const bff = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: asPiBff(pi) });
  const { app } = bff;
  try {
    const created = (await (await app.request("/api/sessions", jsonPost({}))).json()) as { sessionId: string };
    const base = `/api/sessions/${created.sessionId}`;
    const posted = await app.request(`${base}/messages`, jsonPost({ text: "質問" }));
    assert.equal(posted.status, 202);
    const payloadOf = async () => (await (await app.request(base)).json()) as Record<string, unknown>;
    for (let i = 0; i < 100 && (await payloadOf()).status !== "completed"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const before = await payloadOf();
    assert.equal(typeof before.historyTail, "string");
    assert.equal(before.canResetContext, true);

    assert.equal((await app.request(`${base}/context/reset`, jsonPost({}))).status, 400);
    assert.equal((await app.request(`${base}/context/reset`, jsonPost({ historyTail: "stale" }))).status, 409);

    const response = await app.request(`${base}/context/reset`, jsonPost({ historyTail: before.historyTail }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { sessionId: created.sessionId, status: "completed" });
    const after = await payloadOf();
    assert.deepEqual(after.messages, []);
    assert.equal(after.canResetContext, false);
    assert.notEqual(after.historyTail, before.historyTail, "境界が新しい末尾になる");
    const history = (await (await app.request(`${base}/history`)).json()) as { items: Array<{ kind: string }> };
    assert.deepEqual(
      history.items.map((item) => item.kind),
      ["message", "message", "context-reset"],
    );
  } finally {
    await bff.close();
  }
});

test("リセット後の分岐は旧履歴と境界を引き継ぎ、子の context も境界以降だけになる", async () => {
  const { store, record } = await createPersistentFixture();
  await runTurn(store, record, "旧の質問");
  await reset(store, record);
  await runTurn(store, record, "新しい質問");

  const child = await store.fork(record);

  assert.deepEqual(
    store.payload(child).messages.map((message) => message.text),
    ["新しい質問", "スタブの返答です"],
    "子のモデル入力にも旧の発言は入らない",
  );
  assert.deepEqual(historyLabels(store, child), [
    "reset:旧の質問",
    "reset:スタブの返答です",
    "context-reset",
    "active:新しい質問",
    "active:スタブの返答です",
  ]);
  await store.close();
});

test("保存に失敗した境界は取り除かれ、表示・実行・再起動後の文脈が揃う", async () => {
  const { store, record, storeDir, open } = await createPersistentFixture();
  await runTurn(store, record, "旧の質問");
  await store.flush(record);
  const path = sessionJsonlPath(record.id, storeDir);
  // 書込みは symlink を拒む。追記だけを失敗させる
  await rename(path, `${path}.saved`);
  await symlink(`${path}.saved`, path);

  await assert.rejects(reset(store, record), rejectsWith(500));

  assert.equal(record.session.messages.length, 2, "実行側の文脈は戻る");
  assert.equal(store.payload(record).contextResetId, undefined, "境界は payload にも出ない");
  assert.deepEqual(historyLabels(store, record), ["active:旧の質問", "active:スタブの返答です"]);
  assert.equal(record.meta.titleRequestStale, undefined, "境界が保存できないときはタイトルの材料も外さない");
  assert.equal(record.titleRequest, "旧の質問");
  const diskMeta = JSON.parse(await readFile(sessionMetaPath(record.id, storeDir), "utf8")) as Record<string, unknown>;
  assert.equal(diskMeta.titleRequest, "旧の質問", "外した材料は meta にも戻す");
  assert.equal(diskMeta.titleRequestStale, undefined);

  await rm(path);
  await rename(`${path}.saved`, path);
  await store.close();
  const restarted = await open();
  const restored = await restarted.resolve(record.id);
  assert.ok(restored);
  assert.equal(restored.session.messages.length, 2, "再起動後も同じ文脈");
  assert.equal(restarted.payload(restored).contextResetId, undefined);

  await reset(restarted, restored);
  await restarted.close();
  const again = await open();
  const reopened = await again.resolve(record.id);
  assert.ok(reopened);
  assert.equal(reopened.session.messages.length, 0, "保存できた境界は再起動後も効く");
  await again.close();
});

test("リセットの確定待ちの間は、会話を進める送信を受け付けない", async () => {
  const { store, record } = await createFixture();
  await runTurn(store, record, "旧の質問");

  const pending = reset(store, record);
  assert.throws(() => store.postMessage(record, "追い越す送信"), rejectsWith(409));
  await pending;

  assert.equal(record.session.messages.length, 0, "追い越した送信が新しい文脈を始めていない");
  await runTurn(store, record, "確定後の送信");
  assert.deepEqual(historyLabels(store, record).slice(-2), ["active:確定後の送信", "active:スタブの返答です"]);
  await store.close();
});

test("payload と履歴ページは最新の境界の id を載せ、リセットが無ければ載せない", async () => {
  const { store, record } = await createFixture();
  await runTurn(store, record, "1つ目");
  assert.equal(store.payload(record).contextResetId, undefined);
  const before = store.history(record, {});
  assert.ok(before.ok);
  assert.equal(before.page.contextResetId, undefined);

  const boundaryIds: string[] = [];
  for (const text of ["2つ目", "3つ目"]) {
    await reset(store, record);
    const page = store.history(record, {});
    assert.ok(page.ok);
    const boundary = page.page.items.filter((item) => item.kind === "context-reset").at(-1);
    assert.ok(boundary);
    boundaryIds.push(boundary.id);
    assert.equal(page.page.contextResetId, boundary.id);
    assert.equal(store.payload(record).contextResetId, boundary.id);
    await runTurn(store, record, text);
  }
  assert.notEqual(boundaryIds[0], boundaryIds[1], "新しいリセットは別の境界になる");
  await store.close();
});

test("終端の run_end は一覧と同じ件数と確定した末尾を載せ、その末尾でリセットできる", async () => {
  const { store, record } = await createFixture();
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  store.subscribe(record, `${record.generation}:${record.seq}`, (entry) => {
    events.push(entry as unknown as (typeof events)[number]);
  });
  await runTurn(store, record, "旧の質問");
  await reset(store, record);
  await runTurn(store, record, "新しい質問");

  const ends = events.filter((entry) => entry.type === "run_end");
  const last = ends.at(-1)?.data;
  assert.equal(last?.messageCount, store.list()[0].messageCount, "リセット後も一覧と同じ件数");
  assert.equal(last?.messageCount, 4);
  assert.equal(typeof last?.historyTail, "string");
  assert.equal(last?.historyTail, store.payload(record).historyTail);

  const result = await store.resetContext(record, {
    expectHistoryTail: String(last?.historyTail),
    expectSpaceId: SPACE,
  });
  assert.equal(result.sessionId, record.id, "終端の末尾で確認した操作は 409 にならない");
  await store.close();
});

test("リセット後の本文が空の送信は、タイトルの採り直し待ちを解除せず、旧タイトルを要約の入力にもしない", async () => {
  const calls: TitleSummaryGenerateInput[] = [];
  const { store, record } = await createFixture();
  await runTurn(store, record, "旧の依頼");
  await reset(store, record);
  (store as unknown as { titleSummary: unknown }).titleSummary = {
    settings: () => ({
      enabled: true,
      model: { provider: "stub", id: "stub-model" },
      definition: "短く",
      generation: 1,
    }),
    generate: async (input: TitleSummaryGenerateInput) => {
      calls.push(input);
      return { ok: true, title: "新しいタイトル", usage: undefined };
    },
  };

  store.postMessage(record, "添付だけの送信", { titleSource: "" });
  await waitFor(() => store.statusOf(record) === "completed", 3000, "attachment-only run");
  assert.equal(record.meta.titleRequestStale, true, "空の送信では採り直し待ちを解かない");
  assert.equal(record.titleRequest, undefined);
  assert.equal(calls.length, 0, "旧タイトルを材料に生成しない");
  assert.equal(record.titleAttempt, undefined, "試行も消費しない");

  store.postMessage(record, "新しい依頼");
  await waitFor(() => calls.length === 1, 3000, "title summary");
  assert.equal(calls[0].request, "新しい依頼");
  await store.close();
});

test("先行の保存が待っていても、境界だけが先に書かれず、リセット自身の保存の失敗で元に戻る", async () => {
  const { store, record, storeDir } = await createPersistentFixture();
  await runTurn(store, record, "旧の質問");
  await store.flush(record);
  // ラン終端などの保存が待ち行列に残っている状態を作る
  let release!: () => void;
  record.persistTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prior = store.persist(record);
  const writer = record.writer;
  assert.ok(writer);
  const schedule = writer.schedule.bind(writer);
  let writes = 0;
  writer.schedule = async (header, entries) => {
    writes += 1;
    if (writes === 2) throw new Error("disk full");
    return schedule(header, entries);
  };

  const pending = reset(store, record);
  release();
  await prior;
  await assert.rejects(pending, rejectsWith(500));

  assert.equal(writes, 2, "先行の保存とリセットの保存の 2 回だけ書く");
  assert.equal(record.session.messages.length, 2, "実行側は元の文脈");
  const disk = await readFile(sessionJsonlPath(record.id, storeDir), "utf8");
  assert.doesNotMatch(disk, /u7agent:context-reset/, "先行の保存が境界を書いていない");
  await store.close();
});

test("境界と同じ保存でタイトルの材料も外れ、保存できなければどちらも書かれない", async () => {
  const { store, record, storeDir, open } = await createPersistentFixture();
  await runTurn(store, record, "旧の依頼");
  await store.flush(record);
  const metaPath = sessionMetaPath(record.id, storeDir);
  // meta の書込みだけを失敗させる (書込み先をディレクトリにする)
  await rename(metaPath, `${metaPath}.saved`);
  await mkdir(metaPath);
  await writeFile(join(metaPath, "keep"), "x");

  await assert.rejects(reset(store, record), rejectsWith(500));

  assert.equal(record.session.messages.length, 2);
  assert.equal(record.titleRequest, "旧の依頼", "材料も戻る");
  assert.equal(record.meta.titleRequestStale, undefined);
  assert.doesNotMatch(await readFile(sessionJsonlPath(record.id, storeDir), "utf8"), /u7agent:context-reset/);

  await rm(metaPath, { recursive: true });
  await rename(`${metaPath}.saved`, metaPath);
  await reset(store, record);
  await store.close();
  const restarted = await open();
  const restored = await restarted.resolve(record.id);
  assert.ok(restored);
  assert.equal(restored.titleRequest, undefined, "再起動後も旧依頼は材料に戻らない");
  assert.equal(restored.meta.titleRequestStale, true);
  await restarted.close();
});
