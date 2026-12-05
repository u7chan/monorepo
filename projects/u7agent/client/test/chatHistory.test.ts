// 全履歴ページのマージ / 前置き / 再構築の純関数テスト。実 DOM は使わず、バブル列と区切りの順序・状態だけを固定する。
import assert from "node:assert/strict";
import test from "node:test";
import type { Bubble, CompactionMarker, ToolCard } from "../src/lib/chatTypes";
import type { HistoryBundle } from "../src/lib/chatHistory";
import {
  applyHistoryCounts,
  heldHistoryIds,
  historyItemsToBundle,
  mergeHistoryPage,
  prependHistoryPage,
  rebuildHistoryPage,
  rebuildToolBubbleIds,
} from "../src/lib/chatHistory";
import type { CompactionInfo, HistoryItem, HistoryMessageItem, HistoryPage } from "../src/types";

function message(
  id: string,
  context: "active" | "summarized" | "excluded" | "reset",
  text: string,
  role: "user" | "assistant" = "user",
): HistoryMessageItem {
  return { kind: "message", id, context, role, text };
}

function compactionItem(id: string, summary: string): HistoryItem {
  const compaction: CompactionInfo = {
    id,
    parentId: null,
    timestamp: "",
    summary,
    firstKeptEntryId: "",
    tokensBefore: 1,
  };
  return { kind: "compaction", id, compaction };
}

function page(
  items: HistoryItem[],
  overrides: Partial<
    Pick<
      HistoryPage,
      "prevCursor" | "nextCursor" | "hasMore" | "messageCount" | "summarizedMessageCount" | "activeContextStartId"
    >
  > = {},
): HistoryPage {
  const messages = items.filter((item) => item.kind === "message");
  return {
    sessionId: "session-a",
    items,
    prevCursor: overrides.prevCursor ?? null,
    nextCursor: overrides.nextCursor ?? null,
    hasMore: overrides.hasMore ?? false,
    activeContextStartId:
      overrides.activeContextStartId ?? messages.find((item) => item.context === "active")?.id ?? null,
    messageCount: overrides.messageCount ?? messages.length,
    summarizedMessageCount:
      overrides.summarizedMessageCount ?? messages.filter((item) => item.context === "summarized").length,
  };
}

const EMPTY: HistoryBundle = { bubbles: [], markers: [], nextId: 1, toolBubbleIds: {} };

function texts(bubbles: Bubble[]): string[] {
  return bubbles.map((bubble) => `${bubble.context ?? "live"}:${bubble.text}`);
}

function ids(bubbles: Bubble[]): string[] {
  return bubbles.map((bubble) => bubble.entryId ?? `live:${bubble.text}`);
}

function userItem(id: string, text: string): HistoryItem {
  return message(id, "active", text, "user");
}

test("historyItemsToBundle は item を entry id 付きのバブルと区切り位置へ写す", () => {
  const bundle = historyItemsToBundle(1, [
    message("m1", "summarized", "古い質問"),
    compactionItem("c1", "1回目の要約"),
    message("m2", "active", "新しい質問"),
  ]);
  assert.deepEqual(
    bundle.bubbles.map((bubble) => [bubble.entryId, bubble.context, bubble.text]),
    [
      ["m1", "summarized", "古い質問"],
      ["m2", "active", "新しい質問"],
    ],
  );
  assert.deepEqual(
    bundle.markers.map((marker) => [marker.id, marker.index]),
    [["c1", 1]],
  );
  assert.equal(bundle.markers[0].compactions[0].summary, "1回目の要約");
  assert.equal(bundle.bubbles[0].id, 1);
  assert.equal(bundle.bubbles[1].id, 2);
  assert.equal(bundle.nextId, 3);
});

test("historyItemsToBundle は run の所要時間と結末と、応答 item の結末を写す", () => {
  // ターン終端行の値の出どころ。runId と組で載る値と、ターン最後の応答 item が持つ値の両方を写す
  const valued: HistoryMessageItem = {
    ...message("m1", "active", "値のあるターン"),
    runId: "run-1",
    runDurationMs: 80_000,
    runOutcome: "stopped",
  };
  const answer: HistoryMessageItem = {
    ...message("a2", "active", "値のあるターンの応答", "assistant"),
    turnEnd: { outcome: "completed", durationMs: 80_000 },
  };
  const plain = message("m3", "active", "値の無いターン");
  const bundle = historyItemsToBundle(1, [valued, answer, plain]);

  assert.deepEqual(
    bundle.bubbles.map((bubble) => [
      bubble.entryId,
      bubble.runId,
      bubble.runDurationMs,
      bubble.runOutcome,
      bubble.turnEnd?.outcome,
    ]),
    [
      ["m1", "run-1", 80_000, "stopped", undefined],
      ["a2", undefined, undefined, undefined, "completed"],
      ["m3", undefined, undefined, undefined, undefined],
    ],
    "写し忘れると resync で結末が消える",
  );
});

test("heldHistoryIds は区切りを挟んだ item の並びを返す", () => {
  const bundle = historyItemsToBundle(1, [
    message("m1", "active", "a"),
    compactionItem("c1", "要約"),
    message("m2", "active", "b"),
  ]);
  assert.deepEqual(heldHistoryIds(bundle.bubbles, bundle.markers), ["m1", "c1", "m2"]);
});

test("resync は最新ページで新しい側だけを差し替え、取得済みの古いページを残す", () => {
  const older = mergeHistoryPage(
    EMPTY,
    page([userItem("m1", "古い質問"), userItem("m2", "古い答え")], {
      hasMore: true,
      nextCursor: "m1",
      messageCount: 4,
    }),
  );
  assert.equal(older.gap, false);
  const latest = page(
    [
      message("m3", "summarized", "要約された質問"),
      compactionItem("c1", "要約"),
      message("m4", "active", "最新の答え"),
    ],
    { prevCursor: "m2", hasMore: true, messageCount: 4, summarizedMessageCount: 1 },
  );

  const merged = mergeHistoryPage(older, latest);
  assert.equal(merged.gap, false);
  assert.deepEqual(texts(merged.bubbles), [
    "summarized:古い質問",
    "active:古い答え",
    "summarized:要約された質問",
    "active:最新の答え",
  ]);
  assert.equal(merged.bubbles.length, 4, "同じ entry を二度追加しない");
  assert.deepEqual(
    merged.markers.map((marker) => [marker.id, marker.index]),
    [["c1", 3]],
  );
  assert.equal(new Set(merged.bubbles.map((bubble) => bubble.id)).size, merged.bubbles.length, "bubble id は一意");
});

test("保持分と重ならない最新ページは欠落区間を取り直してから適用する (50件保持 + 60件追記)", () => {
  // 最初の 50 件を保持している
  const heldItems = Array.from({ length: 50 }, (_, index) => userItem(`h${index + 1}`, `h${index + 1}`));
  const held = mergeHistoryPage(EMPTY, page(heldItems, { hasMore: false, messageCount: 50 }));
  // 別タブで 60 件追記され、最新ページは p1..p50 (先頭の直前は g10 = 保持分に無い)
  const pending = page(
    Array.from({ length: 50 }, (_, index) => userItem(`p${index + 1}`, `p${index + 1}`)),
    { prevCursor: "g10", hasMore: true, nextCursor: "p1", messageCount: 110 },
  );
  const detected = mergeHistoryPage(held, pending);
  assert.equal(detected.gap, true, "繋がらないページは適用しない");
  assert.deepEqual(ids(detected.bubbles), ids(held.bubbles), "表示は保持分のまま");

  // 欠落区間のページ: 保持分の後半 + 欠落分 (h11..h50 + g1..g10)
  const gapPage = page(
    [
      ...Array.from({ length: 40 }, (_, index) => userItem(`h${index + 11}`, `h${index + 11}`)),
      ...Array.from({ length: 10 }, (_, index) => userItem(`g${index + 1}`, `g${index + 1}`)),
    ],
    { prevCursor: "h10", hasMore: true, nextCursor: "h11", messageCount: 110 },
  );
  const filled = mergeHistoryPage(held, gapPage);
  assert.equal(filled.gap, false);
  assert.deepEqual(ids(filled.bubbles), [
    ...Array.from({ length: 50 }, (_, index) => `h${index + 1}`),
    ...Array.from({ length: 10 }, (_, index) => `g${index + 1}`),
  ]);

  const applied = mergeHistoryPage(filled, pending);
  assert.equal(applied.gap, false);
  assert.deepEqual(ids(applied.bubbles), [
    ...Array.from({ length: 50 }, (_, index) => `h${index + 1}`),
    ...Array.from({ length: 10 }, (_, index) => `g${index + 1}`),
    ...Array.from({ length: 50 }, (_, index) => `p${index + 1}`),
  ]);
  assert.equal(applied.bubbles.length, 110, "欠落も重複も無い");
});

test("欠落区間が 1 ページに収まらない / 分岐が変わったときは最新ページで再構築する", () => {
  const held = mergeHistoryPage(EMPTY, page([userItem("h1", "h1"), userItem("h2", "h2")], { messageCount: 2 }));
  const pending = page([userItem("p1", "p1"), userItem("p2", "p2")], {
    prevCursor: "x9",
    hasMore: true,
    nextCursor: "p1",
    messageCount: 4,
  });
  assert.equal(mergeHistoryPage(held, pending).gap, true);
  // 欠落区間のページも繋がらない = 1 ページでは埋まらない
  const gapPage = page([userItem("y1", "y1")], { prevCursor: "x8", messageCount: 4 });
  assert.equal(mergeHistoryPage(held, gapPage).gap, true);
  const rebuilt = rebuildHistoryPage(held, pending);
  assert.equal(rebuilt.gap, false);
  assert.deepEqual(ids(rebuilt.bubbles), ["p1", "p2"]);
});

test("最新ページが空 (ブランチに item が無い) なら保持分を捨てる", () => {
  const held = mergeHistoryPage(EMPTY, page([userItem("old1", "old1")], { messageCount: 1 }));
  const merged = mergeHistoryPage(held, page([], { prevCursor: null, messageCount: 0 }));
  assert.equal(merged.gap, false);
  assert.deepEqual(merged.bubbles, []);
});

test("prevCursor が null のページ (ブランチ先頭) は保持分を捨てて組み直す", () => {
  const held = mergeHistoryPage(EMPTY, page([userItem("old1", "old1")], { messageCount: 3 }));
  const branch = page([userItem("x1", "x1"), userItem("x2", "x2")], {
    prevCursor: null,
    hasMore: true,
    nextCursor: "x1",
    messageCount: 3,
  });
  const merged = mergeHistoryPage(held, branch);
  assert.equal(merged.gap, false);
  assert.deepEqual(ids(merged.bubbles), ["x1", "x2"]);
});

test("保持分の途中を prevCursor が指すページは、そこまで残して置き換える", () => {
  const held = mergeHistoryPage(
    EMPTY,
    page([userItem("h1", "h1"), userItem("h2", "h2"), userItem("h3", "h3")], { messageCount: 5 }),
  );
  const merged = mergeHistoryPage(
    held,
    page([userItem("h3", "h3"), userItem("h4", "h4")], {
      prevCursor: "h2",
      hasMore: true,
      nextCursor: "h3",
      messageCount: 5,
    }),
  );
  assert.equal(merged.gap, false);
  assert.deepEqual(ids(merged.bubbles), ["h1", "h2", "h3", "h4"]);
});

test("pending の送信エコーは他クライアントの同一文面 entry では消費しない", () => {
  const heldItems = [
    userItem("h1", "同じ質問"),
    ...Array.from({ length: 10 }, (_, index) => userItem(`h${index + 2}`, `x${index}`)),
  ];
  const held = mergeHistoryPage(EMPTY, page(heldItems, { hasMore: true, nextCursor: "h1", messageCount: 11 }));
  const echo: Bubble = {
    id: 99,
    role: "user",
    text: "同じ質問",
    tools: [],
    skillLoads: [],
    runId: "run-mine",
    since: "h1",
  };
  // 最新ページは保持分と重なる (h2..h11) が、送信分の entry はまだ無い
  const overlapping = page(
    Array.from({ length: 10 }, (_, index) => userItem(`h${index + 2}`, `x${index}`)),
    { prevCursor: "h1", hasMore: true, nextCursor: "h2", messageCount: 11 },
  );
  const keptEcho = mergeHistoryPage(held, overlapping, { live: [echo], pendingEchoIds: [99] });
  assert.equal(keptEcho.gap, false);
  assert.deepEqual(keptEcho.pendingEchoIds, [99], "過去の同一文面では消費しない");
  assert.equal(keptEcho.bubbles.filter((bubble) => bubble.id === 99).length, 1);

  // 別クライアントの entry (別 runId) は run id が一致せず、本文も同じだが消費しない
  const withOtherEntry = page(
    [
      ...Array.from({ length: 10 }, (_, index) => userItem(`h${index + 2}`, `x${index}`)),
      { kind: "message", id: "n1", context: "active", role: "user", text: "同じ質問", runId: "run-other" },
    ],
    { prevCursor: "h1", hasMore: true, nextCursor: "h2", messageCount: 12 },
  );
  const keptPending = mergeHistoryPage(held, withOtherEntry, { live: [echo], pendingEchoIds: [99] });
  assert.deepEqual(keptPending.pendingEchoIds, [99], "別 run の entry では消費しない");
  assert.equal(
    keptPending.bubbles.some((bubble) => bubble.id === 99),
    true,
    "他クライアントの entry ではエコーを消さない",
  );
  assert.equal(keptPending.bubbles.filter((bubble) => bubble.entryId === "n1").length, 1);
});

test("run 対応を失った item (runId 無し) は本文の正規形 + since で pending エコーへ吸収する", () => {
  const held = mergeHistoryPage(EMPTY, page([userItem("m1", "old")], { hasMore: true, nextCursor: "m1" }));
  const echo: Bubble = {
    id: 99,
    role: "user",
    text: "mine",
    tools: [],
    skillLoads: [],
    runId: "run-mine",
    since: "m1",
  };
  // サーバー再起動で復元した item は runId を持たない。runId の一致は見つからないので本文で縮退する
  const merged = mergeHistoryPage(
    held,
    page([userItem("m1", "old"), userItem("m2", "mine")], {
      prevCursor: null,
      hasMore: false,
      nextCursor: null,
      messageCount: 2,
    }),
    { live: [echo], pendingEchoIds: [99] },
  );
  assert.deepEqual(merged.pendingEchoIds, [], "pending を残さない");
  assert.deepEqual(
    merged.bubbles.map((bubble) => [bubble.entryId, bubble.text]),
    [
      ["m1", "old"],
      ["m2", "mine"],
    ],
    "履歴 item 1 件だけを残す",
  );
});

test("確定済みライブバブルはページの手前へ戻し、送信直後のエコーは末尾に残す", () => {
  const held = mergeHistoryPage(
    EMPTY,
    page([userItem("m1", "m1")], { hasMore: true, nextCursor: "m1", messageCount: 3 }),
  );
  const settled: Bubble = { id: 2, settled: true, role: "assistant", text: "古い応答", tools: [], skillLoads: [] };
  const echo: Bubble = { id: 3, role: "user", text: "新しい質問", tools: [], skillLoads: [] };
  const merged = mergeHistoryPage(
    held,
    page([userItem("m2", "m2")], { prevCursor: "m1", hasMore: true, nextCursor: "m2", messageCount: 3 }),
    { live: [settled, echo], pendingEchoIds: [3] },
  );
  assert.deepEqual(texts(merged.bubbles), ["live:古い応答", "active:m1", "active:m2", "live:新しい質問"]);
  assert.deepEqual(merged.pendingEchoIds, [3]);
});

test("確定済みライブバブルを戻した分だけ区切りの位置もずれる", () => {
  const held = mergeHistoryPage(
    EMPTY,
    page([userItem("m0", "m0")], { hasMore: true, nextCursor: "m0", messageCount: 3 }),
  );
  const settled: Bubble = { id: 3, settled: true, role: "user", text: "古いターン", tools: [], skillLoads: [] };
  const merged = mergeHistoryPage(
    held,
    page([userItem("m1", "a"), compactionItem("c1", "要約"), userItem("m2", "b")], {
      prevCursor: "m0",
      hasMore: true,
      nextCursor: "m1",
      messageCount: 3,
    }),
    { live: [settled] },
  );
  assert.deepEqual(texts(merged.bubbles), ["live:古いターン", "active:m0", "active:a", "active:b"]);
  assert.deepEqual(
    merged.markers.map((marker) => [marker.id, marker.index]),
    [["c1", 3]],
  );
});

test("applyHistoryCounts は未取得の summarized が先頭にあっても位置をずらさない", () => {
  // 全体 5 件のうち summarized 3 件。クライアントは新しい 2 件だけ保持している
  const bubbles: Bubble[] = historyItemsToBundle(1, [
    message("m4", "active", "d"),
    message("m5", "active", "e"),
  ]).bubbles;
  const updated = applyHistoryCounts(bubbles, [], 5, 3);
  assert.deepEqual(texts(updated), ["active:d", "active:e"]);
  // さらに古いページ (m1..m3) を足すと、先頭 3 件が summarized になる
  const prepended = prependHistoryPage(
    { bubbles: updated, markers: [], nextId: 3, toolBubbleIds: {}, messageCount: 5, summarizedMessageCount: 3 },
    page(
      [
        message("m1", "summarized", "a"),
        message("m2", "summarized", "b"),
        message("m3", "summarized", "c"),
        message("m4", "active", "d"),
        message("m5", "active", "e"),
      ],
      {
        messageCount: 5,
        summarizedMessageCount: 3,
      },
    ),
  );
  assert.deepEqual(texts(prepended.bubbles), ["summarized:a", "summarized:b", "summarized:c", "active:d", "active:e"]);
});

test("上方向の追加取得は carried のライブバブルを item と突き合わせて消費し、順序を崩さない", () => {
  const items = (from: number, to: number): HistoryItem[] =>
    Array.from({ length: to - from }, (_, index) => userItem(`m${from + index}`, `m${from + index}`));
  // legacy 初期表示 (entryId 無し) で m1..m7
  const legacy: Bubble[] = Array.from({ length: 7 }, (_, index) => ({
    id: index + 1,
    role: "user",
    text: `m${index + 1}`,
    tools: [],
    skillLoads: [],
  }));
  // 最新ページ m5..m7 を適用 → m5..m7 だけ消費され、m1..m4 が carried で残る
  const latest = mergeHistoryPage(
    EMPTY,
    page(items(5, 8), { prevCursor: "x", hasMore: true, nextCursor: "m5", messageCount: 7 }),
    { live: legacy },
  );
  assert.deepEqual(
    latest.bubbles.map((bubble) => bubble.text),
    ["m1", "m2", "m3", "m4", "m5", "m6", "m7"],
  );
  assert.deepEqual(
    latest.bubbles.filter((bubble) => bubble.entryId === undefined).map((bubble) => bubble.text),
    ["m1", "m2", "m3", "m4"],
  );

  // 上方向 1 回目 m3,m4: carried の m3,m4 を消費し、残り m1,m2 は追加分の手前へ
  const first = prependHistoryPage(
    { ...latest, messageCount: 7, summarizedMessageCount: 0 },
    page(items(3, 5), { prevCursor: "m2", hasMore: true, nextCursor: "m3", messageCount: 7 }),
  );
  assert.deepEqual(
    first.bubbles.map((bubble) => bubble.text),
    ["m1", "m2", "m3", "m4", "m5", "m6", "m7"],
  );
  assert.deepEqual(
    first.bubbles.filter((bubble) => bubble.entryId === undefined).map((bubble) => bubble.text),
    ["m1", "m2"],
    "重複せず、未取得分だけが残る",
  );

  // 上方向 2 回目 m1,m2: 残った carried も消費され、全件が entryId 付きになる
  const second = prependHistoryPage(
    { ...first, messageCount: 7, summarizedMessageCount: 0 },
    page(items(1, 3), { prevCursor: null, hasMore: false, nextCursor: null, messageCount: 7 }),
  );
  assert.deepEqual(
    second.bubbles.map((bubble) => bubble.text),
    ["m1", "m2", "m3", "m4", "m5", "m6", "m7"],
  );
  assert.equal(
    second.bubbles.some((bubble) => bubble.entryId === undefined),
    false,
  );
  assert.equal(new Set(second.bubbles.map((bubble) => bubble.entryId)).size, 7);
});

test("保持分が最新ページと同一のときは gap にしない (同じページの再同期)", () => {
  const items = Array.from({ length: 5 }, (_, index) => userItem(`m${index + 1}`, `m${index + 1}`));
  // 最新ページの prevCursor は保持窓の 1 つ外側を指す
  const latest = page(items, { prevCursor: "outside", hasMore: true, nextCursor: "m1", messageCount: 10 });
  const held = mergeHistoryPage(EMPTY, latest);
  assert.equal(held.gap, false);
  const again = mergeHistoryPage(held, latest);
  assert.equal(again.gap, false, "同じページの再同期で gap と誤判定しない");
  assert.deepEqual(
    ids(again.bubbles),
    items.map((item) => item.id),
  );
});

test("前置きしても保持分より新しい確定ライブバブルは末尾に残る", () => {
  const held = mergeHistoryPage(
    EMPTY,
    page([userItem("m1", "m1"), userItem("m2", "m2")], {
      hasMore: true,
      nextCursor: "m1",
      messageCount: 4,
    }),
  );
  const settled: Bubble = { id: 9, settled: true, role: "assistant", text: "新しい応答", tools: [], skillLoads: [] };
  const withTail = { ...held, bubbles: [...held.bubbles, settled], messageCount: 4, summarizedMessageCount: 0 };
  const prepended = prependHistoryPage(
    withTail,
    page([userItem("m0", "m0")], { prevCursor: null, hasMore: false, nextCursor: null, messageCount: 4 }),
  );
  assert.deepEqual(
    prepended.bubbles.map((bubble) => bubble.text),
    ["m0", "m1", "m2", "新しい応答"],
    "保持分より後ろのライブは先頭へ動かさない",
  );
});

test("legacy の区切りだけがある状態でも最新ページを gap にせず適用する", () => {
  const compaction: CompactionInfo = {
    id: "c1",
    parentId: null,
    timestamp: "",
    summary: "要約",
    firstKeptEntryId: "",
    tokensBefore: 1,
  };
  const legacy: HistoryBundle = {
    bubbles: [{ id: 1, role: "user", text: "u1", tools: [], skillLoads: [] }],
    markers: [{ id: "legacy-c", index: 1, compactions: [compaction] }],
    nextId: 2,
    toolBubbleIds: {},
  };
  const merged = mergeHistoryPage(
    legacy,
    page([userItem("m1", "u1")], { prevCursor: "outside", hasMore: true, nextCursor: "m1", messageCount: 2 }),
    { live: legacy.bubbles },
  );
  assert.equal(merged.gap, false, "legacy の区切りは連続性判定の邪魔をしない");
  assert.deepEqual(
    merged.bubbles.map((bubble) => bubble.entryId),
    ["m1"],
  );
  assert.deepEqual(merged.markers, [], "legacy の区切りは履歴ページの区切りへ置き換わる");
});

test("古いページの前置きは重複を捨て、区切りの位置をずらす", () => {
  const current = historyItemsToBundle(10, [message("m3", "active", "c"), compactionItem("c2", "2回目")]);
  const prepended = prependHistoryPage(
    {
      bubbles: current.bubbles,
      markers: current.markers,
      nextId: current.nextId,
      toolBubbleIds: {},
      messageCount: 3,
      summarizedMessageCount: 0,
    },
    page(
      [
        message("m1", "summarized", "a"),
        compactionItem("c1", "1回目"),
        message("m2", "summarized", "b"),
        message("m3", "active", "c"),
      ],
      {
        messageCount: 3,
        summarizedMessageCount: 2,
        activeContextStartId: "m3",
      },
    ),
  );
  assert.equal(prepended.prepended, 2);
  assert.deepEqual(
    prepended.bubbles.map((bubble) => [bubble.entryId, bubble.context]),
    [
      ["m1", "summarized"],
      ["m2", "summarized"],
      ["m3", "active"],
    ],
  );
  assert.deepEqual(
    prepended.markers.map((marker: CompactionMarker) => [marker.id, marker.index]),
    [
      ["c1", 1],
      ["c2", 3],
    ],
  );
});

// What: 履歴ページの assistant item のモデルはバブルへ写り、null (不明) はそのまま保って user には付かない
test("historyItemsToBundle は assistant のモデルを写し、null は不明として保つ", () => {
  const known: HistoryMessageItem = {
    ...message("m1", "active", "既知のモデル", "assistant"),
    model: "openai/gpt-6-luna",
  };
  const unknown: HistoryMessageItem = {
    ...message("m2", "active", "不明なモデル", "assistant"),
    model: null,
  };
  const bundle = historyItemsToBundle(1, [known, unknown, userItem("m3", "質問")]);
  assert.equal(bundle.bubbles[0]?.model, "openai/gpt-6-luna");
  assert.equal(bundle.bubbles[1]?.model, null);
  assert.equal(bundle.bubbles[2]?.model, undefined, "user はモデルを持たない");
});

// What: 同じ call が 2 つのバブルに載っても、索引は先に持つバブルだけを指す (後に足した分で持ち主を変えない)
test("rebuildToolBubbleIds は同じ call を最初に持つバブルへ割り当てる", () => {
  const card = (id: string): ToolCard => ({ id, name: "read", args: "{}", phase: "done", output: "" });
  const bubble = (id: number, text: string, tools: ToolCard[]): Bubble => ({
    id,
    role: "assistant",
    text,
    tools,
    skillLoads: [],
  });
  const bubbles = [bubble(1, "", [card("call-a")]), bubble(2, "本文", [card("call-a"), card("call-b")])];
  assert.deepEqual(rebuildToolBubbleIds(bubbles), { "call-a": 1, "call-b": 2 });
});

function resetItem(id: string, at?: number): HistoryItem {
  return { kind: "context-reset", id, ...(at !== undefined ? { at } : {}) };
}

test("リセットの境界 item は圧縮とは別の区切りとして、位置と時刻を持つ", () => {
  const bundle = historyItemsToBundle(1, [message("m1", "reset", "旧"), resetItem("r1", 5), userItem("m2", "新")]);

  assert.deepEqual(bundle.markers, [{ id: "r1", index: 1, compactions: [], reset: { at: 5 } }]);
  assert.deepEqual(texts(bundle.bubbles), ["reset:旧", "active:新"]);
});

test("リセット前に読んだ古いページは、最新ページの resync で位置から文脈外へ分類し直される", () => {
  // リセット前: 古い 3 件と新しい 2 件をすべて active として保持している
  const before = mergeHistoryPage(
    EMPTY,
    page([userItem("m1", "a"), userItem("m2", "b"), userItem("m3", "c"), userItem("m4", "d"), userItem("m5", "e")]),
  );
  // リセット後の最新ページ: 末尾 2 件 + 境界 + 新しい 1 件。件数はリセット以降だけを数える
  const after = mergeHistoryPage(
    { bubbles: before.bubbles, markers: before.markers, nextId: before.nextId, toolBubbleIds: before.toolBubbleIds },
    page([message("m4", "reset", "d"), message("m5", "reset", "e"), resetItem("r1"), userItem("m6", "f")], {
      prevCursor: "m3",
      messageCount: 1,
      summarizedMessageCount: 0,
    }),
  );

  assert.equal(after.gap, false);
  assert.deepEqual(texts(after.bubbles), ["reset:a", "reset:b", "reset:c", "reset:d", "reset:e", "active:f"]);
  assert.deepEqual(
    after.markers.map((marker) => [marker.id, marker.index]),
    [["r1", 5]],
  );
});

test("リセット以降の要約済み件数は、リセットより前を数えずに先頭から割り当てる", () => {
  const bundle = historyItemsToBundle(1, [
    message("m1", "reset", "旧"),
    resetItem("r1"),
    message("m2", "summarized", "新1"),
    message("m3", "active", "新2"),
  ]);

  const updated = applyHistoryCounts(bundle.bubbles, bundle.markers, 2, 1);

  assert.deepEqual(texts(updated), ["reset:旧", "summarized:新1", "active:新2"]);
});

test("リセット前に要求した古いページの件数では、リセット後の画面を戻さない", () => {
  const afterReset = mergeHistoryPage(
    EMPTY,
    page([message("m3", "reset", "c"), resetItem("r1"), userItem("m4", "新")], {
      prevCursor: null,
      hasMore: true,
      nextCursor: "m3",
      messageCount: 1,
      summarizedMessageCount: 0,
    }),
  );
  // リセット前の件数 (全 4 件・うち要約済み 2 件) を載せた古いページが、リセット後に届く
  const stale = prependHistoryPage(
    {
      bubbles: afterReset.bubbles,
      markers: afterReset.markers,
      nextId: afterReset.nextId,
      toolBubbleIds: afterReset.toolBubbleIds,
      messageCount: 1,
      summarizedMessageCount: 0,
    },
    page([message("m1", "summarized", "a"), message("m2", "summarized", "b")], {
      messageCount: 4,
      summarizedMessageCount: 2,
      nextCursor: null,
    }),
  );

  assert.deepEqual(texts(stale.bubbles), ["reset:a", "reset:b", "reset:c", "active:新"]);
});
