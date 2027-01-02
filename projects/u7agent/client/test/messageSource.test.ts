// リレー経由の投稿の送信元を、履歴・実行開始・未 entry 化の送信から写し、画面の送信と取り違えないことを検証する。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chatReducer } from "../src/hooks/chatReducer";
import { initialChatState } from "../src/lib/chatState";
import type { Bubble } from "../src/lib/chatTypes";
import type { HistoryPage, MessageSource, PendingSend, SessionPayload } from "../src/types";

// MessageView は AttachedFiles 経由で api/http.ts (location.origin を読む) を辿るため、先に shim を置く
globalThis.location ??= { origin: "http://localhost" } as Location;
const { MessageView } = await import("../src/components/chat/MessageView");

const MUSE: MessageSource = { kind: "relay", id: "ab12cd34", label: "Muse" };

function payload(overrides: Partial<SessionPayload> = {}): SessionPayload {
  return {
    sessionId: "s-1",
    piSessionId: "pi-s-1",
    cwd: "",
    eventGeneration: "gen-1",
    historyGeneration: "",
    titleSummary: { origin: "auto" },
    pendingSends: [],
    notify: false,
    networkAccess: { mode: "allow", approved: false },
    status: "running",
    title: "",
    createdAt: 1,
    lastUsedAt: 1,
    serverNow: 1,
    queueDepth: 0,
    pinned: false,
    lastSeq: 1,
    run: null,
    messages: [],
    compactions: [],
    ...overrides,
  };
}

function page(items: HistoryPage["items"]): HistoryPage {
  return {
    sessionId: "s-1",
    items,
    prevCursor: null,
    hasMore: false,
    nextCursor: null,
    activeContextStartId: null,
    messageCount: items.length,
    summarizedMessageCount: 0,
  };
}

const userItem = (id: string, text: string, source?: MessageSource): HistoryPage["items"][number] => ({
  kind: "message",
  id,
  context: "active",
  role: "user",
  text,
  ...(source === undefined ? {} : { source }),
});

const users = (bubbles: Bubble[]) =>
  bubbles.filter((bubble) => bubble.role === "user").map((bubble) => [bubble.text, bubble.source]);

function render(source?: MessageSource): string {
  return renderToStaticMarkup(
    createElement(MessageView, {
      bubble: {
        id: 1,
        role: "user",
        text: "依頼",
        tools: [],
        skillLoads: [],
        ...(source === undefined ? {} : { source }),
      },
      skillBadges: [],
      copied: false,
      singleColumn: false,
      rootCwd: "/workspace",
      onCopy: () => {},
      copiedId: "",
      copyFailure: () => undefined,
      onCopyTool: () => {},
      copiedAll: false,
      onCopyAll: () => {},
    }),
  );
}

test("履歴と payload の送信元をバブルへ写す", () => {
  const fromHistory = chatReducer(initialChatState, {
    type: "resyncHistory",
    page: page([userItem("m1", "外から", MUSE), userItem("m2", "画面から")]),
  });
  assert.deepEqual(users(fromHistory.bubbles), [
    ["外から", MUSE],
    ["画面から", undefined],
  ]);

  const fromPayload = chatReducer(initialChatState, {
    type: "resync",
    payload: payload({ messages: [{ role: "user", text: "外から", sendId: "send-1", source: MUSE }] }),
  });
  assert.deepEqual(users(fromPayload.bubbles), [["外から", MUSE]]);
});

test("まだ履歴に載っていない送信も、未送信・実行中のどちらでも送信元を持つ", () => {
  for (const state of ["unsent", "running"] as const) {
    const pendingSends: PendingSend[] = [{ sendId: "send-1", text: "外から", at: 1, state, source: MUSE }];
    const next = chatReducer(initialChatState, { type: "resync", payload: payload({ pendingSends }) });
    assert.deepEqual(users(next.bubbles), [["外から", MUSE]], state);
  }
});

test("以前に画面から送った同じ本文があっても、リレー経由の実行開始は別の投稿として出す", () => {
  const before = chatReducer(initialChatState, { type: "resyncHistory", page: page([userItem("m1", "続けて")]) });
  const start = {
    type: "runStart",
    runId: "run-1",
    initialSendId: "send-1",
    prompt: "続けて",
    at: 2,
    startedAt: 2,
  } as const;
  const started = chatReducer(before, { ...start, source: MUSE });
  assert.deepEqual(users(started.bubbles), [
    ["続けて", undefined],
    ["続けて", MUSE],
  ]);
});

test("送信応答を待つ自分のエコーは、同じ本文のリレー経由の送信に吸収されない", () => {
  const echoed = chatReducer(initialChatState, { type: "localUser", text: "続けて", at: 1 });
  const pendingSends: PendingSend[] = [{ sendId: "send-1", text: "続けて", at: 1, state: "running", source: MUSE }];
  const pending = chatReducer(echoed, { type: "resync", payload: payload({ pendingSends }) });
  assert.equal(users(pending.bubbles).length, 2);

  const history = chatReducer(echoed, { type: "resyncHistory", page: page([userItem("m1", "続けて", MUSE)]) });
  assert.equal(users(history.bubbles).length, 2);
});

test("送信元があれば名前とリレーの印と画像を出し、無ければ従来の表示にする", () => {
  const relay = render(MUSE);
  assert.match(relay, />Muse</);
  assert.match(relay, />リレー</);
  assert.match(relay, /src="\/api\/source-icons\/ab12cd34"/);
  assert.doesNotMatch(relay, /あなた/);

  const own = render();
  assert.match(own, />あなた</);
  assert.doesNotMatch(own, /リレー|<img/);
});

test("名前や id が無い・不正な送信元でも、画像を要求せずに表示する", () => {
  for (const source of [{ kind: "relay" }, { kind: "relay", id: "../agents" }] satisfies MessageSource[]) {
    const html = render(source);
    assert.match(html, />外部クライアント</);
    assert.doesNotMatch(html, /<img/);
  }
});
