// 設定 → ランタイムの「起動元の会話」の通常クリック。所属が分かる別スペースは会話を URL に載せてから
// スペースを選び直し、同じ / 不明 / 一覧に無い所属は現在のスペースで開く。

import assert from "node:assert/strict";
import test from "node:test";
import type { Space } from "server";
import { openOwnerSession, openPushSession } from "../src/lib/ownerLink";
import { sessionIdOf, type Route } from "../src/lib/route";

const normal: Space = { id: "default", name: "既定", createdAt: 0 };
const demo: Space = { id: "space-1111111111111111", name: "デモ", createdAt: 1 };

/** 実行した操作の列。載せた会話と、切り替え先 / 開いた会話の ID だけを見る */
function run(ownerSpaceId: string | undefined, spaces: Space[] = [normal, demo]): string[] {
  const calls: string[] = [];
  openOwnerSession("session-1", ownerSpaceId, {
    spaces,
    currentSpaceId: "default",
    navigate: (route: Route) => calls.push(`navigate:${sessionIdOf(route)}`),
    selectSpace: (spaceId) => calls.push(`select:${spaceId}`),
    openInPlace: (sessionId) => calls.push(`open:${sessionId}`),
  });
  return calls;
}

test("所属が分かる別スペースは、会話を URL に載せてからスペースを選び直す", () => {
  assert.deepEqual(run(demo.id), ["navigate:session-1", `select:${demo.id}`]);
});

test("現在のスペース・所属不明・一覧に無い所属は現在のスペースで開く", () => {
  assert.deepEqual(run(normal.id), ["open:session-1"]);
  assert.deepEqual(run(undefined), ["open:session-1"]);
  assert.deepEqual(run("unknown"), ["open:session-1"]);
});

async function runPush(spaceId: string | undefined, { unsent, accept = true }: { unsent: boolean; accept?: boolean }) {
  const calls: string[] = [];
  await openPushSession("session-1", spaceId, {
    current: () => ({ spaces: [normal, demo], selectedId: "default" }),
    hasUnsentInput: () => unsent,
    confirm: async (target) => {
      calls.push(`confirm:${target.id}`);
      return accept;
    },
    navigate: (route: Route) => calls.push(`navigate:${sessionIdOf(route)}`),
    select: (id) => calls.push(`select:${id}`),
    openInPlace: (sessionId) => calls.push(`open:${sessionId}`),
  });
  return calls;
}

test("Web 通知から別スペースの会話を開くとき、未送信の入力があれば確認し、取り消すと何も変えない", async () => {
  const opened = ["navigate:session-1", `select:${demo.id}`];
  assert.deepEqual(await runPush(demo.id, { unsent: false }), opened);
  assert.deepEqual(await runPush(demo.id, { unsent: true }), [`confirm:${demo.id}`, ...opened]);
  assert.deepEqual(await runPush(demo.id, { unsent: true, accept: false }), [`confirm:${demo.id}`]);
});

test("Web 通知の会話が現在のスペースか所属不明なら、確認せずにその場で開く", async () => {
  assert.deepEqual(await runPush(normal.id, { unsent: true }), ["open:session-1"]);
  assert.deepEqual(await runPush(undefined, { unsent: true }), ["open:session-1"]);
});
