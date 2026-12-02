// 会話データの全削除サービス。公開ジョブ・serve の起動中が「範囲の会話」のときだけ 409 にすること (範囲外の
// スペースは巻き込まない) を、偽の依存で見る。API の入口を通る振る舞いは conversation-reset-api.test.ts が受け持つ。

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ConversationDataLock } from "../src/conversations/data-lock";
import { createConversationReset, type ConversationResetDeps } from "../src/conversations/reset-service";
import { SandboxRequestError } from "../src/sandbox/client";
import type { ConversationDataRow } from "../src/sessions";

const SPACE_A = "space-aaaaaaaaaaaaaaaa";
const SPACE_B = "space-bbbbbbbbbbbbbbbb";

const row = (id: string, spaceId: string): ConversationDataRow =>
  ({ id, meta: { spaceId }, workdir: "", uploads: "", status: "idle", cleanupPending: false }) as never;

async function fixture(
  t: test.TestContext,
  options: { rows: ConversationDataRow[]; publishing?: string[]; starting?: string[] },
) {
  const storeDir = await mkdtemp(join(tmpdir(), "u7agent-reset-service-"));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const deps: ConversationResetDeps = {
    store: {
      storeDir,
      storeError: undefined,
      conversationDataRows: () => options.rows,
      deleteSession: async () => true,
      beginReset: () => () => {},
      settleOperations: async () => {},
    },
    spaces: { beginReset: () => () => {}, require: (value) => String(value) },
    db: {
      listSpaces: () => [
        { id: SPACE_A, name: "A", createdAt: 1 },
        { id: SPACE_B, name: "B", createdAt: 2 },
      ],
      listProjects: () => [],
      countConversationCwdRows: () => ({ variables: 0 }),
      deleteConversationData: () => ({ projects: 0, variables: 0, spaces: 0 }),
      sharedContents: { listSharedContents: () => [] },
    },
    sharedContents: { activeSessionIds: () => new Set(options.publishing ?? []) },
    workspace: {
      deleteDirectory: async () => {},
      listFiles: async () => {
        throw new SandboxRequestError("not found", 404);
      },
    },
    capabilities: { getCapabilities: async () => ["no-follow-parents-v1"] },
    serve: {
      runtimeStatus: async () => ({ reachable: false }),
      startingSessionIds: () => options.starting ?? [],
      discardDebug: async () => {},
      debugServers: async () => ({ servers: [] }),
    },
    lock: new ConversationDataLock(),
  };
  return createConversationReset(deps);
}

const refusedWith = (code: string) => (error: unknown) =>
  (error as { statusCode?: number }).statusCode === 409 && (error as { code?: string }).code === code;

test("範囲の会話の公開ジョブが進行中なら 409 publish_running で止める", async (t) => {
  const reset = await fixture(t, { rows: [row("aaaaaaaaaa", SPACE_A)], publishing: ["aaaaaaaaaa"] });
  await assert.rejects(reset.reset({ scope: "space", spaceId: SPACE_A }), refusedWith("publish_running"));
  await assert.rejects(reset.reset({ scope: "all" }), refusedWith("publish_running"));
});

test("別のスペースの公開ジョブは、そのスペースを消す全削除を止めない", async (t) => {
  const reset = await fixture(t, {
    rows: [row("aaaaaaaaaa", SPACE_A), row("bbbbbbbbbb", SPACE_B)],
    publishing: ["bbbbbbbbbb"],
  });
  const result = await reset.reset({ scope: "space", spaceId: SPACE_A });
  assert.equal(result.complete, true);
});

test("会話の行が無い公開ジョブは範囲を判定できないので止める", async (t) => {
  const reset = await fixture(t, { rows: [row("aaaaaaaaaa", SPACE_A)], publishing: ["cccccccccc"] });
  await assert.rejects(reset.reset({ scope: "space", spaceId: SPACE_A }), refusedWith("publish_running"));
});

test("範囲の会話の serve を起動している最中なら 409 serve_running で止め、別スペースの起動は止めない", async (t) => {
  const rows = [row("aaaaaaaaaa", SPACE_A), row("bbbbbbbbbb", SPACE_B)];
  const own = await fixture(t, { rows, starting: ["aaaaaaaaaa"] });
  await assert.rejects(own.reset({ scope: "space", spaceId: SPACE_A }), refusedWith("serve_running"));
  const other = await fixture(t, { rows, starting: ["bbbbbbbbbb"] });
  assert.equal((await other.reset({ scope: "space", spaceId: SPACE_A })).complete, true);
  await assert.rejects(other.reset({ scope: "all" }), refusedWith("serve_running"));
});
