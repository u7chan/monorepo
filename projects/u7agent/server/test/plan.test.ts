// 計画ツールの契約: 検証 / 項目ごとの時間 / mask と、会話の場面ごとの計画の有効期間。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createAgentCatalog } from "../src/agents";
import { createPlanToolDefinitions, timedPlanItems, validatePlanItems } from "../src/plan-tool";
import { createMutableSecretMasker, createSecretMasker, REDACTED } from "../src/redact";
import type { SandboxWorkspaceClient } from "../src/sandbox/client";
import type { EventEntry, Plan, PlanItem } from "../src/schema";
import { SessionStore, type SessionRecord } from "../src/sessions";
import { createStubPi, waitFor } from "./stub-pi";

type Item = Pick<PlanItem, "text" | "status">;
const SECRET = "sk-plan-secret-value";
const PLANNED = "計画して";

const workspace = {
  createDir: async (path: string) => ({ path }),
  listFiles: async (path: string) => ({ path: path || ".", entries: [], truncated: false }),
} as unknown as SandboxWorkspaceClient;

/** 計画の更新を順に実行するスタブの会話。更新には実物のツール定義を使う */
async function createFixture(t: TestContext, updates: Item[][], options: { callDelayMs?: number } = {}) {
  const storeDir = await mkdtemp(join(tmpdir(), "u7agent-plan-"));
  const masker = createMutableSecretMasker([SECRET]);
  const current: { store?: SessionStore; id?: string } = {};
  const calls = updates.map((items) => ({
    name: "update_plan",
    args: { items },
    execute: async (toolCallId: string, args: unknown) => {
      assert.ok(current.store);
      const [definition] = createPlanToolDefinitions({
        enabled: true,
        sessionId: current.id,
        masker,
        host: current.store.planHost(),
      });
      return definition.execute(toolCallId, args as never, undefined, undefined, undefined as never);
    },
  }));
  const pi = createStubPi({
    chunkDelayMs: 2,
    bodylessToolRounds: {
      prompt: PLANNED,
      calls,
      reply: "ここまでです",
      ...(options.callDelayMs === undefined ? {} : { callDelayMs: options.callDelayMs }),
    },
  });
  const open = async () => {
    const store = new SessionStore({
      pi,
      catalog: createAgentCatalog(),
      storeDir,
      workspace,
      rootCwd: "/tmp/project",
      masker,
    });
    await store.init();
    current.store = store;
    return store;
  };
  const store = await open();
  const record = await store.create();
  current.id = record.id;
  t.after(async () => {
    await current.store?.close();
    await rm(storeDir, { recursive: true, force: true });
  });
  const reopen = async () => {
    await current.store?.close();
    const next = await open();
    const restored = await next.resolve(record.id);
    assert.ok(restored);
    return { store: next, record: restored };
  };
  return { store, record, masker, reopen };
}

async function runTurn(store: SessionStore, record: SessionRecord, text: string) {
  const sent = store.postMessage(record, text);
  await waitFor(() => store.statusOf(record) === "completed", 3000, `run: ${text}`);
  return sent;
}

const statuses = (plan: Plan | undefined) => plan?.items.map((item) => item.status);

test("不正な計画は理由つきで断り、上限ちょうどは通す", () => {
  const step = (text: string, status: Item["status"] = "pending"): Item => ({ text, status });
  assert.match(validatePlanItems([]) ?? "", /1 to 30/);
  assert.match(validatePlanItems(Array.from({ length: 31 }, () => step("a"))) ?? "", /1 to 30/);
  assert.match(validatePlanItems([step("  ")]) ?? "", /must not be empty/);
  assert.match(validatePlanItems([step("a".repeat(201))]) ?? "", /at most 200/);
  assert.match(validatePlanItems(Array.from({ length: 16 }, () => step("a".repeat(200)))) ?? "", /in total/);
  assert.match(validatePlanItems([step("a", "in_progress"), step("b", "in_progress")]) ?? "", /at most one/);
  assert.equal(validatePlanItems(Array.from({ length: 15 }, () => step("a".repeat(200)))), undefined);
});

test("所要時間は「進行中」を経た項目だけが測れ、文言が変わると測り直す", () => {
  const first = timedPlanItems(
    [
      { text: "調べる", status: "in_progress" },
      { text: "直す", status: "pending" },
      { text: "試す", status: "pending" },
    ],
    [],
    100,
  );
  const second = timedPlanItems(
    [
      { text: "調べる", status: "completed" },
      { text: "直す", status: "completed" },
      { text: "試す", status: "in_progress" },
    ],
    first,
    400,
  );
  assert.deepEqual(second, [
    { text: "調べる", status: "completed", startedAt: 100, completedAt: 400 },
    { text: "直す", status: "completed", completedAt: 400 },
    { text: "試す", status: "in_progress", startedAt: 400 },
  ]);
  const third = timedPlanItems(
    [
      { text: "調べる", status: "completed" },
      { text: "全体を試す", status: "in_progress" },
    ],
    second,
    900,
  );
  assert.deepEqual(third, [second[0], { text: "全体を試す", status: "in_progress", startedAt: 900 }]);
});

test("計画は tool_end と payload に載り、再起動の後も時刻まで同じで、次の run で消える", async (t) => {
  const { store, record, reopen } = await createFixture(t, [
    [
      { text: "調べる", status: "in_progress" },
      { text: "直す", status: "pending" },
    ],
    [
      { text: "調べる", status: "completed" },
      { text: "直す", status: "in_progress" },
    ],
  ]);
  const events: EventEntry[] = [];
  store.subscribe(record, undefined, (entry) => events.push(entry));
  await runTurn(store, record, PLANNED);

  const plan = store.payload(record).plan;
  assert.deepEqual(statuses(plan), ["completed", "in_progress"], "完了した run でも自動で完了にしない");
  assert.equal(typeof plan?.items[0].startedAt, "number");
  const ends = events.filter((entry) => entry.type === "tool_end");
  assert.deepEqual(ends.at(-1)?.data.plan, plan);

  const restarted = await reopen();
  assert.deepEqual(restarted.store.payload(restarted.record).plan, plan);

  await runTurn(restarted.store, restarted.record, "別の依頼");
  assert.equal(restarted.store.payload(restarted.record).plan, undefined);
  const again = await reopen();
  assert.equal(again.store.payload(again.record).plan, undefined);
});

test("失敗した更新は前の計画を消さない", async (t) => {
  const { store, record } = await createFixture(t, [
    [{ text: "調べる", status: "in_progress" }],
    [{ text: "", status: "completed" }],
  ]);
  const events: EventEntry[] = [];
  store.subscribe(record, undefined, (entry) => events.push(entry));
  await runTurn(store, record, PLANNED);
  const last = events.filter((entry) => entry.type === "tool_end").at(-1);
  assert.equal(last?.data.isError, true);
  assert.equal(last?.data.plan, undefined);
  assert.deepEqual(statuses(store.payload(record).plan), ["in_progress"]);
});

test("止めた run の計画は、止めた時点のまま残る", async (t) => {
  const { store, record } = await createFixture(
    t,
    [[{ text: "調べる", status: "in_progress" }], [{ text: "調べる", status: "completed" }]],
    { callDelayMs: 100 },
  );
  store.postMessage(record, PLANNED);
  await waitFor(() => store.payload(record).plan !== undefined, 3000, "first plan");
  await store.stop(record);
  assert.deepEqual(statuses(store.payload(record).plan), ["in_progress"]);
});

test("送り直しは破棄した枝の計画を残さず、文脈リセットの後も計画を出さない", async (t) => {
  const { store, record } = await createFixture(t, [[{ text: "調べる", status: "in_progress" }]]);
  const sent = await runTurn(store, record, PLANNED);
  await store.rewindAndPost(record, sent.sendId, "別の言い方");
  await waitFor(() => store.statusOf(record) === "completed", 3000, "rewind");
  assert.equal(store.payload(record).plan, undefined);
  assert.equal(store.planHost().latestPlan(record.id), undefined);

  await runTurn(store, record, PLANNED);
  assert.ok(store.payload(record).plan);
  await store.resetContext(record, {
    expectHistoryTail: store.payload(record).historyTail ?? "",
    expectSpaceId: "default",
  });
  assert.equal(store.payload(record).plan, undefined);
});

test("履歴のクリアを配る resync に、消した計画を載せない", async (t) => {
  const { store, record } = await createFixture(t, [[{ text: "調べる", status: "completed" }]]);
  await runTurn(store, record, PLANNED);
  const before = store.payload(record);
  assert.ok(before.plan);
  const seq = record.seq;
  await store.clearHistory(record.id, {
    expectHistoryGeneration: before.historyGeneration,
    expectSpaceId: "default",
  });
  const resyncs = record.events.filter((entry) => entry.seq > seq && entry.type === "resync");
  assert.equal(resyncs.length, 1);
  assert.equal((resyncs[0].data as { plan?: Plan }).plan, undefined);
});

test("エージェントがツールを外している会話では、履歴に計画があっても出さない", async (t) => {
  const { store, record } = await createFixture(t, [[{ text: "調べる", status: "in_progress" }]]);
  await runTurn(store, record, PLANNED);
  record.agent = { ...record.agent, toolNames: ["read"] };
  assert.equal(store.payload(record).plan, undefined);
});

test("秘密値は保存する details・SSE・payload のどれにも出ない", async (t) => {
  const { store, record, masker } = await createFixture(t, [
    [{ text: `${SECRET} を差し替える`, status: "in_progress" }],
    [{ text: `${SECRET} を差し替える`, status: "completed" }],
  ]);
  const events: EventEntry[] = [];
  store.subscribe(record, undefined, (entry) => events.push(entry));
  await runTurn(store, record, PLANNED);

  const [item] = store.payload(record).plan?.items ?? [];
  assert.equal(item.text, `${REDACTED} を差し替える`);
  assert.equal(typeof item.startedAt, "number", "マスクした文言でも前の項目と対応する");
  assert.doesNotMatch(JSON.stringify(store.planHost().latestPlan(record.id)), new RegExp(SECRET));
  assert.doesNotMatch(JSON.stringify(events), new RegExp(SECRET));
  assert.doesNotMatch(JSON.stringify(store.payload(record)), new RegExp(SECRET));

  masker.setSecrets([SECRET, "差し替える"]);
  assert.doesNotMatch(store.payload(record).plan?.items[0].text ?? "", /差し替える/, "後から登録した値も隠す");
});

test("run の外では更新を受け付けず、無効な会話には定義を組まない", async () => {
  const host = { activeRunId: () => undefined, latestPlan: () => undefined };
  const options = { masker: createSecretMasker([]), host, sessionId: "session" };
  assert.deepEqual(createPlanToolDefinitions({ ...options, enabled: false }), []);
  const [definition] = createPlanToolDefinitions({ ...options, enabled: true });
  await assert.rejects(
    definition.execute("call", { items: [{ text: "a", status: "pending" }] }, undefined, undefined, undefined as never),
    /実行中ではない/,
  );
});
