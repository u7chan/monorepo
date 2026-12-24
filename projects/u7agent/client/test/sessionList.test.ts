// セッション一覧の並び順とピン留めの分離。DOM を使わない。
import assert from "node:assert/strict";
import test from "node:test";
import { sortSessions, splitByPinned } from "../src/lib/sessionList";
import type { SessionSummary } from "../src/types";

const session = (sessionId: string, lastUsedAt: number): SessionSummary => ({
  sessionId,
  title: sessionId,
  agentId: "agent",
  status: "idle",
  queueDepth: 0,
  messageCount: 0,
  createdAt: lastUsedAt,
  lastUsedAt,
  titleSummary: { origin: "auto" },
  notify: false,
  canHandoff: true,
  hasRawLog: false,
  serveCommand: null,
  pinned: false,
});

test("ピン留めを先にし、それぞれ lastUsedAt の降順で並べ、同時刻の元順を保つ", () => {
  const sessions = [
    session("unpinned-old", 100),
    session("unpinned-new", 300),
    { ...session("pinned-old", 100), pinned: true },
    { ...session("pinned-first", 300), pinned: true },
    { ...session("pinned-tied", 300), pinned: true },
  ];

  assert.deepEqual(
    sortSessions(sessions).map((item) => item.sessionId),
    ["pinned-first", "pinned-tied", "pinned-old", "unpinned-new", "unpinned-old"],
  );
  assert.equal(sessions[0]?.sessionId, "unpinned-old", "入力の並びは変えない");
});

test("ピン留めの分離は入力の並びを変えず、pinned が true の行だけを先へ集める", () => {
  const sessions = [
    session("unpinned-new", 300),
    { ...session("pinned-old", 100), pinned: true },
    session("unpinned-old", 200),
    { ...session("pinned-new", 250), pinned: true },
  ];

  const { pinned, rest } = splitByPinned(sessions);

  assert.deepEqual(
    pinned.map((item) => item.sessionId),
    ["pinned-old", "pinned-new"],
  );
  assert.deepEqual(
    rest.map((item) => item.sessionId),
    ["unpinned-new", "unpinned-old"],
  );
});

test("ピン留めが無いときは全件がそのまま rest へ入る", () => {
  const sessions = [session("a", 2), session("b", 1)];

  const { pinned, rest } = splitByPinned(sessions);

  assert.deepEqual(pinned, []);
  assert.deepEqual(
    rest.map((item) => item.sessionId),
    ["a", "b"],
  );
});
