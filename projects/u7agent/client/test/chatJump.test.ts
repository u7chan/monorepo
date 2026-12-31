import assert from "node:assert/strict";
import test from "node:test";
import type { ChatRenderItem } from "../src/lib/chatItems";
import { chatJumpStep } from "../src/lib/chatJump";

const item = (bubble: { entryId?: string; runId?: string; role?: string }): ChatRenderItem =>
  ({ kind: "message", key: "k", bubble: { role: "user", ...bubble } }) as unknown as ChatRenderItem;
const request = { seq: 1, sessionId: "s", entryId: "e1", runId: "r1" };
const base = { request, historyReady: true, hasMore: false, loading: false, requestedAt: null };

test("読み込み済みの発言へは、その位置へ移る", () => {
  assert.deepEqual(chatJumpStep({ ...base, items: [item({ entryId: "e0" }), item({ entryId: "e1" })] }), {
    kind: "scroll",
    index: 1,
  });
});

test("entry の id をまだ持たない送信直後の発言は、実行 ID で見つける", () => {
  const items = [item({ role: "assistant", runId: "r1" }), item({ runId: "r1" })];
  assert.deepEqual(chatJumpStep({ ...base, items }), { kind: "scroll", index: 1 });
});

test("未読込の発言へは履歴を遡り、取得中は待つ", () => {
  const items = [item({ entryId: "e9" })];
  assert.equal(chatJumpStep({ ...base, items, hasMore: true }).kind, "load-older");
  assert.equal(chatJumpStep({ ...base, items, hasMore: true, loading: true }).kind, "wait");
});

test("同じ実行の追加発言だけが読み込まれているときは、そこで止まらず履歴を遡る", () => {
  const items = [item({ entryId: "e2", runId: "r1" })];
  assert.equal(chatJumpStep({ ...base, items, hasMore: true }).kind, "load-older");
});

test("会話を切り替えた直後は、最初の履歴ページが届くまで諦めずに待つ", () => {
  const items = [item({ entryId: "e9" })];
  assert.equal(chatJumpStep({ ...base, items, historyReady: false }).kind, "wait");
});

test("先頭まで読んでも無い、または遡りに失敗したときは諦める", () => {
  const items = [item({ entryId: "e9" })];
  assert.equal(chatJumpStep({ ...base, items }).kind, "give-up");
  assert.equal(chatJumpStep({ ...base, items, hasMore: true, requestedAt: 1 }).kind, "give-up");
});
