// assistant 応答の TTFT と tok/s 計測。本文・思考・ツール引数のうち最初に届いた空でない差分の
// 時刻を TTFT に使い、空の差分と一括配信の toolcall_delta では記録しないことを固定する。
import assert from "node:assert/strict";
import test from "node:test";
import type { PiSessionEvent, PiSessionLike, PiSessionMessageLike } from "../src/pi-runtime";
import { createSecretMasker } from "../src/redact";
import { createRunEventBridge } from "../src/run-events";
import type { MessageMetrics, SSEEventType, ToolCall, ToolTiming, Usage } from "../src/schema";

const USAGE_50: Usage = {
  input: 100,
  output: 50,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 150,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const USAGE_500: Usage = {
  ...USAGE_50,
  output: 500,
  totalTokens: 600,
};

interface MetricsHarness {
  bridge: ReturnType<typeof createRunEventBridge>;
  messageMetrics: WeakMap<object, MessageMetrics>;
  usageMetrics: () => MessageMetrics | undefined;
  callbackMetrics: () => MessageMetrics | undefined;
}

function createHarness(): MetricsHarness {
  const session = { messages: [] as object[] };
  const messageMetrics = new WeakMap<object, MessageMetrics>();
  const events: { type: SSEEventType; data: Record<string, unknown> }[] = [];
  let reported: MessageMetrics | undefined;
  const bridge = createRunEventBridge({
    session: session as unknown as PiSessionLike,
    runId: "run-metrics",
    masker: createSecretMasker([]),
    cwd: "/tmp/project",
    tools: new Map<string, ToolCall>(),
    toolTimings: new Map<string, ToolTiming>(),
    messageMetrics,
    compactionMeta: new Map(),
    emit: (type, data) => {
      events.push({ type, data: data as Record<string, unknown> });
    },
    emitResync: () => {},
    onAssistantMetrics: (_message, _assistantId, metrics) => {
      reported = metrics;
    },
    onRetryScheduled: () => {},
    onRetryAttemptStart: () => {},
    onRetryEnd: () => {},
    onSettled: () => {},
  });
  const usageMetrics = (): MessageMetrics | undefined => {
    const usage = events.findLast((event) => event.type === "usage");
    return usage?.data.metrics as MessageMetrics | undefined;
  };
  return {
    bridge,
    messageMetrics,
    usageMetrics,
    callbackMetrics: () => reported,
  };
}

const update = (type: string, delta?: string): PiSessionEvent => ({
  type: "message_update",
  assistantMessageEvent: { type, ...(delta === undefined ? {} : { delta }) },
});

function finishAssistant(bridge: ReturnType<typeof createRunEventBridge>, usage?: Usage): PiSessionMessageLike {
  const message: PiSessionMessageLike = {
    role: "assistant",
    content: [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.txt" } }],
    stopReason: "toolUse",
    ...(usage ? { usage } : {}),
  };
  bridge.listener({ type: "message_end", message });
  return message;
}

test("ツール引数だけの応答では最初の引数が届くまでの待ち時間を tok/s の分母に含めない", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const h = createHarness();
  h.bridge.listener({ type: "message_start", message: { role: "assistant" } });
  t.mock.timers.tick(1_000);
  h.bridge.listener(update("toolcall_start"));
  h.bridge.listener(update("toolcall_delta", '{"path":'));
  t.mock.timers.tick(500);
  h.bridge.listener(update("toolcall_delta", '"a.txt"}'));
  h.bridge.listener(update("toolcall_end"));
  const message = finishAssistant(h.bridge, USAGE_50);

  // What: duration 1500ms のうち最初の引数までの 1000ms を除いた 500ms で 50 tok を割る
  const expected: MessageMetrics = { durationMs: 1_500, ttftMs: 1_000, tokensPerSecond: 100 };
  assert.deepEqual(h.messageMetrics.get(message), expected);
  assert.deepEqual(h.usageMetrics(), expected);
  assert.deepEqual(h.callbackMetrics(), expected);
});

test("空の差分が先に届いても記録せず、最初の空でない差分の時刻を使う", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const h = createHarness();
  h.bridge.listener({ type: "message_start", message: { role: "assistant" } });
  t.mock.timers.tick(400);
  // 名前や ID だけの先頭チャンクなど、空の差分では TTFT を記録しない
  h.bridge.listener(update("toolcall_delta", ""));
  h.bridge.listener(update("toolcall_delta"));
  h.bridge.listener(update("thinking_delta", ""));
  h.bridge.listener(update("text_delta", ""));
  t.mock.timers.tick(600);
  h.bridge.listener(update("toolcall_delta", '{"path":'));
  t.mock.timers.tick(500);
  h.bridge.listener(update("toolcall_delta", '"a.txt"}'));
  const message = finishAssistant(h.bridge, USAGE_50);

  // What: 空の差分 (400ms) ではなく最初の空でない差分 (1000ms) を TTFT にする
  assert.deepEqual(h.messageMetrics.get(message), {
    durationMs: 1_500,
    ttftMs: 1_000,
    tokensPerSecond: 100,
  });
});

test("空の差分だけの応答では TTFT を残さず、応答全体の時間で tok/s を割る", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const h = createHarness();
  h.bridge.listener({ type: "message_start", message: { role: "assistant" } });
  t.mock.timers.tick(800);
  h.bridge.listener(update("toolcall_start"));
  h.bridge.listener(update("toolcall_delta", ""));
  h.bridge.listener(update("toolcall_end"));
  t.mock.timers.tick(200);
  const message = finishAssistant(h.bridge, USAGE_50);

  // What: 空の差分だけでは ttftMs を省略し、全体の 1000ms で 50 tok を割る
  const metrics = h.messageMetrics.get(message);
  assert.deepEqual(metrics, { durationMs: 1_000, tokensPerSecond: 50 });
  assert.equal(Object.hasOwn(metrics ?? {}, "ttftMs"), false);
});

test("ツール引数差分が 1 件だけ、または一括の塊で届く応答では応答全体の時間で tok/s を割る", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const h = createHarness();

  // 差分 1 件で message_end が同時刻
  h.bridge.listener({ type: "message_start", message: { role: "assistant" } });
  t.mock.timers.tick(1_000);
  h.bridge.listener(update("toolcall_delta", '{"path":"a.txt"}'));
  const sameTick = finishAssistant(h.bridge, USAGE_50);
  assert.deepEqual(h.messageMetrics.get(sameTick), { durationMs: 1_000, tokensPerSecond: 50 });
  assert.equal(Object.hasOwn(h.messageMetrics.get(sameTick) ?? {}, "ttftMs"), false);

  // 引数を一括で送るプロバイダで、差分と message_end が数 ms ずれる場合
  h.bridge.listener({ type: "message_start", message: { role: "assistant" } });
  t.mock.timers.tick(5_000);
  h.bridge.listener(update("toolcall_start"));
  h.bridge.listener(update("toolcall_delta", '{"path":"a.txt"}'));
  h.bridge.listener(update("toolcall_end"));
  t.mock.timers.tick(2);
  const delayedEnd = finishAssistant(h.bridge, USAGE_500);
  const delayedMetrics = h.messageMetrics.get(delayedEnd);
  assert.deepEqual(delayedMetrics, { durationMs: 5_002, tokensPerSecond: (500 * 1_000) / 5_002 });
  assert.equal(Object.hasOwn(delayedMetrics ?? {}, "ttftMs"), false);

  // 並列ツール呼び出しが同じ塊 (数 ms 以内) で複数届いた場合も一括とみなす
  h.bridge.listener({ type: "message_start", message: { role: "assistant" } });
  t.mock.timers.tick(5_000);
  h.bridge.listener(update("toolcall_delta", '{"path":"a.txt"}'));
  t.mock.timers.tick(2);
  h.bridge.listener(update("toolcall_delta", '{"path":"b.txt"}'));
  t.mock.timers.tick(2);
  const parallelBatch = finishAssistant(h.bridge, USAGE_500);
  const parallelMetrics = h.messageMetrics.get(parallelBatch);
  assert.deepEqual(parallelMetrics, { durationMs: 5_004, tokensPerSecond: (500 * 1_000) / 5_004 });
  assert.equal(Object.hasOwn(parallelMetrics ?? {}, "ttftMs"), false);
});

test("思考の後にツール引数が届く応答では最初の思考差分の時刻を維持する", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const h = createHarness();
  h.bridge.listener({ type: "message_start", message: { role: "assistant" } });
  t.mock.timers.tick(400);
  h.bridge.listener(update("thinking_delta", "調べる"));
  t.mock.timers.tick(600);
  h.bridge.listener(update("toolcall_delta", '{"path":"a.txt"}'));
  t.mock.timers.tick(400);
  const message = finishAssistant(h.bridge, USAGE_50);

  // What: 最初の thinking_delta (400ms) を基準にし、生成区間 1000ms で 50 tok を割る
  assert.deepEqual(h.messageMetrics.get(message), {
    durationMs: 1_400,
    ttftMs: 400,
    tokensPerSecond: 50,
  });
});

test("ツール引数の後に本文が届く応答では最初のツール引数差分の時刻を維持する", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const h = createHarness();
  h.bridge.listener({ type: "message_start", message: { role: "assistant" } });
  t.mock.timers.tick(400);
  h.bridge.listener(update("toolcall_delta", '{"path":"a.txt"}'));
  t.mock.timers.tick(600);
  h.bridge.listener(update("text_delta", "確認します"));
  t.mock.timers.tick(400);
  const message = finishAssistant(h.bridge, USAGE_50);

  // What: 最初の toolcall_delta (400ms) を基準にし、生成区間 1000ms で 50 tok を割る
  assert.deepEqual(h.messageMetrics.get(message), {
    durationMs: 1_400,
    ttftMs: 400,
    tokensPerSecond: 50,
  });
});

test("最初に届いた空でない差分が本文の応答と usage 無しの応答の条件は変えない", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const h = createHarness();

  h.bridge.listener({ type: "message_start", message: { role: "assistant" } });
  t.mock.timers.tick(500);
  h.bridge.listener(update("text_delta", "こんにちは"));
  t.mock.timers.tick(500);
  const withText = finishAssistant(h.bridge, USAGE_50);
  assert.deepEqual(h.messageMetrics.get(withText), {
    durationMs: 1_000,
    ttftMs: 500,
    tokensPerSecond: 100,
  });

  // usage が無い応答ではツール引数差分があっても tok/s を出さない
  h.bridge.listener({ type: "message_start", message: { role: "assistant" } });
  t.mock.timers.tick(500);
  h.bridge.listener(update("toolcall_delta", '{"path":'));
  t.mock.timers.tick(500);
  h.bridge.listener(update("toolcall_delta", '"a.txt"}'));
  const withoutUsage = finishAssistant(h.bridge);
  const metrics = h.messageMetrics.get(withoutUsage);
  assert.deepEqual(metrics, { durationMs: 1_000, ttftMs: 500 });
  assert.equal(Object.hasOwn(metrics ?? {}, "tokensPerSecond"), false);
});
