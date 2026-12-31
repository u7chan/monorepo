// 会話 1 件の分析の検証。ターンの区切り・時間と結末の突き合わせ・トークンの数え方・集計に含めない実行を固定する。
import assert from "node:assert/strict";
import test from "node:test";
import type { RunMetricsRow } from "../src/app-db";
import { createBffApp } from "../src/app";
import { CONTEXT_RESET_CUSTOM_TYPE, type PiSessionEntryLike } from "../src/pi-runtime";
import { createSecretMasker } from "../src/redact";
import type { SessionAnalytics } from "../src/schema";
import { projectSessionAnalytics } from "../src/session-analytics";
import { asPiBff, createStubPi, waitFor } from "./stub-pi";

let nextId = 0;
const user = (content: string, runId?: string): PiSessionEntryLike & { testRunId?: string } => ({
  type: "message",
  id: `e${(nextId += 1)}`,
  message: { role: "user", content },
  ...(runId === undefined ? {} : { testRunId: runId }),
});
const usage = (input: number, output: number, cacheRead = 0, cacheWrite = 0, total = 0) => ({
  input,
  output,
  cacheRead,
  cacheWrite,
  totalTokens: input + output + cacheRead + cacheWrite,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total },
});
const answer = (value?: ReturnType<typeof usage>, model = "m1"): PiSessionEntryLike => {
  const message = { role: "assistant", content: [], provider: "p", model, ...(value ? { usage: value } : {}) };
  return { type: "message", id: `e${(nextId += 1)}`, message };
};
const run = (runId: string, overrides: Partial<RunMetricsRow> = {}): RunMetricsRow => ({
  sessionId: "s",
  runId,
  initialSendId: runId,
  sentAt: 1_000,
  startedAt: 3_000,
  endedAt: 13_000,
  waitMs: 4_000,
  outcome: "completed",
  copied: false,
  ...overrides,
});

function project(
  entries: PiSessionEntryLike[],
  runs: RunMetricsRow[] = [],
  options: { activeRunId?: string; secrets?: string[] } = {},
): SessionAnalytics {
  return projectSessionAnalytics({
    sessionId: "s",
    entries,
    runIdOf: (entry) => (entry as { testRunId?: string }).testRunId,
    runs,
    activeRunId: options.activeRunId,
    contextWindow: 100_000,
    masker: createSecretMasker(options.secrets ?? []),
  });
}

test("作業時間は回答待ちとキュー待ちを含まず、それぞれ別の値で返す", () => {
  const { turns } = project([user("依頼", "r1"), answer()], [run("r1")]);
  assert.equal(turns[0].state, "completed");
  assert.deepEqual(turns[0].timing, { durationMs: 6_000, waitMs: 4_000, queueMs: 2_000 });
});

test("同じ実行に取り込まれた追加メッセージは 1 ターンとして数える", () => {
  const { turns } = project(
    [user("依頼", "r1"), answer(usage(10, 1)), user("追加", "r1"), answer(usage(20, 2)), user("次", "r2"), answer()],
    [run("r1"), run("r2")],
  );
  assert.deepEqual(
    turns.map((turn) => [turn.label, turn.responses, turn.tokens.input]),
    [
      ["依頼", 2, 30],
      ["次", 1, 0],
    ],
  );
});

test("終了時刻の無い実行は、実行中と中断を区別し、時間を持たない", () => {
  const open = { endedAt: null, waitMs: null, outcome: null };
  const { turns } = project([user("途切れた", "r1"), user("いま", "r2")], [run("r1", open), run("r2", open)], {
    activeRunId: "r2",
  });
  assert.deepEqual(
    turns.map((turn) => [turn.state, turn.timing]),
    [
      ["interrupted", undefined],
      ["running", undefined],
    ],
  );
});

test("時間の記録が無い旧履歴は発言ごとに区切り、トークンだけを返す", () => {
  const { turns } = project([user("古い 1"), answer(usage(10, 5)), user("古い 2"), answer(usage(20, 6))]);
  assert.deepEqual(
    turns.map((turn) => [turn.state, turn.tokens.input, turn.tokens.output]),
    [
      ["unrecorded", 10, 5],
      ["unrecorded", 20, 6],
    ],
  );
});

test("文脈の大きさはキャッシュを含む入力の合計で、使用量の無い応答は点にしない", () => {
  const { turns, context } = project([
    user("依頼", "r1"),
    answer(usage(100, 7, 2_000, 300, 0.5)),
    answer(usage(0, 0)),
    answer(),
    answer(usage(50, 3, 2_400, 0, 0.25), "m2"),
  ]);
  assert.deepEqual(context, [
    { turn: 0, tokens: 2_400 },
    { turn: 0, tokens: 2_450 },
  ]);
  assert.deepEqual(turns[0].tokens, { input: 150, output: 10, cacheRead: 4_400, cacheWrite: 300 });
  assert.equal(turns[0].costUsd, 0.75);
  assert.deepEqual(turns[0].models, ["p/m1", "p/m2"]);
});

test("圧縮とリセットは、直後の応答の手前の位置で返す", () => {
  const { marks } = project([
    user("依頼", "r1"),
    answer(usage(10, 1)),
    { type: "compaction", id: "c1" },
    answer(usage(5, 1)),
    { type: "custom", customType: CONTEXT_RESET_CUSTOM_TYPE, id: "x1" },
  ]);
  assert.deepEqual(marks, [
    { kind: "compaction", beforePoint: 1 },
    { kind: "reset", beforePoint: 2 },
  ]);
});

test("現在の履歴に無い実行は集計せず、件数だけを返す", () => {
  const result = project([user("送り直し", "r2"), answer()], [run("r1"), run("r2"), run("r3")], { activeRunId: "r3" });
  assert.deepEqual(
    result.turns.map((turn) => turn.runId),
    ["r2"],
  );
  assert.equal(result.omittedRuns, 1);
});

test("依頼文は添付の注記を外して 1 行にし、秘密値を伏せる", () => {
  const { turns } = project(
    [user("鍵は secret-value-123\nです\n\n<attached_files>\n- /tmp/a.png\n</attached_files>")],
    [],
    { secrets: ["secret-value-123"] },
  );
  assert.equal(turns[0].label.includes("secret-value-123"), false);
  assert.equal(turns[0].label.includes("attached_files"), false);
  assert.equal(turns[0].label.includes("\n"), false);
});

test("GET /api/sessions/:id/analytics は実行の記録と履歴を突き合わせ、無い会話は 404", async () => {
  const pi = createStubPi({ chunkDelayMs: 1 });
  const { app, store, close } = await createBffApp({ cwd: "/tmp/project", sessionStoreDir: null, pi: asPiBff(pi) });
  try {
    const record = await store.create();
    store.postMessage(record, "分析して");
    await waitFor(() => record.run?.status === "completed", 3000, "run completed");
    const response = await app.request(`/api/sessions/${record.id}/analytics`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as SessionAnalytics;
    assert.equal(body.turns.length, 1);
    assert.equal(body.turns[0].state, "completed");
    assert.equal(body.turns[0].timing?.durationMs, record.runOutcomes.get(record.run?.id ?? "")?.durationMs);
    assert.equal(body.context.length, body.turns[0].responses);
    assert.equal(body.omittedRuns, 0);
    assert.equal((await app.request("/api/sessions/unknown/analytics")).status, 404);
  } finally {
    await close();
  }
});
