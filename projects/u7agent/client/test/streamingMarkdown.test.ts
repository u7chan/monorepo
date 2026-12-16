import assert from "node:assert/strict";
import test from "node:test";
import { STREAMING_MARKDOWN_THROTTLE_MS, streamingMarkdownPlan } from "../src/lib/streamingMarkdown";

const base = {
  text: "a",
  shown: "",
  streaming: true,
  pending: false,
  lastShownAt: 0,
  now: 1_000,
};

test("ストリーミングの先頭と間隔を空けた更新は即時表示する", () => {
  assert.deepEqual(streamingMarkdownPlan(base), { type: "show" });
  assert.deepEqual(streamingMarkdownPlan({ ...base, shown: "a", text: "ab", lastShownAt: 1_000, now: 1_500 }), {
    type: "show",
  });
});

test("間隔内の連続更新は残り時間を待ち、待機中は最新の反映に任せる", () => {
  const plan = streamingMarkdownPlan({ ...base, shown: "a", text: "ab", lastShownAt: 1_000, now: 1_030 });
  assert.deepEqual(plan, { type: "schedule", delayMs: STREAMING_MARKDOWN_THROTTLE_MS - 30 });
  assert.deepEqual(
    streamingMarkdownPlan({ ...base, shown: "a", text: "abc", pending: true, lastShownAt: 1_000, now: 1_100 }),
    { type: "keep" },
  );
});

test("確定時は待機を捨てて最新の全文を即時反映する", () => {
  assert.deepEqual(
    streamingMarkdownPlan({ ...base, text: "final", shown: "a", streaming: false, pending: true, now: 1_010 }),
    { type: "show" },
  );
});

test("表示済みと同じ本文なら反映も待機もせず、残った待機だけ止める", () => {
  assert.deepEqual(streamingMarkdownPlan({ ...base, text: "a", shown: "a" }), { type: "keep" });
  assert.deepEqual(streamingMarkdownPlan({ ...base, text: "a", shown: "a", pending: true }), { type: "cancel" });
  assert.deepEqual(streamingMarkdownPlan({ ...base, text: "a", shown: "a", streaming: false, pending: true }), {
    type: "cancel",
  });
});
