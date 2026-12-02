// 会話データ (エクスポート・全削除) の文言と判定。画面の見せ方は純関数で固定する。
import assert from "node:assert/strict";
import test from "node:test";
import {
  CONVERSATION_PLAINTEXT_NOTE,
  CONVERSATION_SHARED_CONTENT_NOTE,
  canDeleteSpaces,
  canIncludeProjects,
  effectiveExportOptions,
  exportCheckHeadline,
  exportFailureNote,
  exportScopeOf,
  largestFolders,
  resetBodyOf,
  resetCautions,
  resetCheckRows,
  resetResultSummary,
  sessionExportBlockedReason,
} from "../src/lib/conversationData";
import type { ConversationExportCheck, ConversationResetCheck } from "../src/types";

const resetCheck = (overrides: Partial<ConversationResetCheck> = {}): ConversationResetCheck => ({
  sessions: 3,
  running: 0,
  projects: 1,
  variables: 0,
  spaces: 0,
  sharedContents: 0,
  debugServers: 0,
  orphans: false,
  deletable: true,
  ...overrides,
});

test("平文の注意は、マスクされないものを具体的に挙げる", () => {
  for (const word of [".env", "添付", "OAuth", "8 文字未満", "削除済みの古いキー"]) {
    assert.ok(CONVERSATION_PLAINTEXT_NOTE.includes(word), word);
  }
});

test("範囲の選択はスペースを選択中のものに解決する", () => {
  assert.deepEqual(exportScopeOf("all", "space-a"), { kind: "all" });
  assert.deepEqual(exportScopeOf("space", "space-a"), { kind: "space", spaceId: "space-a" });
  assert.deepEqual(resetBodyOf("all", "space-a", false), { scope: "all", deleteSpaces: false });
  assert.deepEqual(resetBodyOf("space", "space-a", true), { scope: "space", spaceId: "space-a", deleteSpaces: true });
});

test("スペースの行を消す選択肢は、消せるスペースがあるときだけ出す", () => {
  assert.equal(canDeleteSpaces("all", "default", 0), false);
  assert.equal(canDeleteSpaces("all", "default", 2), true);
  assert.equal(canDeleteSpaces("space", "default", 2), false);
  assert.equal(canDeleteSpaces("space", "space-a", 0), true);
});

test("プロジェクトの同梱は、追加スペース 1 つだけの書き出しでは選べず、送る値からも外す", () => {
  const on = { attachments: true, workspaces: true, projects: true };
  assert.equal(canIncludeProjects("all", "space-a"), true);
  assert.equal(canIncludeProjects("space", "default"), true);
  assert.equal(canIncludeProjects("space", "space-a"), false);
  assert.deepEqual(effectiveExportOptions(on, "space", "space-a"), { ...on, projects: false });
  assert.deepEqual(effectiveExportOptions(on, "all", "space-a"), on);
  assert.deepEqual(effectiveExportOptions(on, "space", "default"), on);
});

test("削除前の件数は 0 の行を出さない", () => {
  assert.deepEqual(resetCheckRows(resetCheck()), [
    { label: "会話", value: "3 件" },
    { label: "プロジェクトの登録", value: "1 件" },
  ]);
  assert.deepEqual(resetCheckRows(resetCheck({ sessions: 0, projects: 0 })), []);
});

test("削除前の注意は該当するものだけを、共有コンテンツの扱いとともに出す", () => {
  assert.deepEqual(resetCautions(resetCheck()), []);
  const cautions = resetCautions(resetCheck({ running: 2, sharedContents: 4, debugServers: 1, orphans: true }));
  assert.equal(cautions.length, 4);
  assert.ok(cautions[0]?.includes("2 件"));
  assert.ok(cautions[1]?.includes(CONVERSATION_SHARED_CONTENT_NOTE));
  assert.ok(cautions[2]?.includes("止めません"));
});

test("結果の要約は、全部消えたか一部が残ったかを先頭で分ける", () => {
  const deleted = { sessions: 2, projects: 1, variables: 3, spaces: 0 };
  assert.equal(
    resetResultSummary({ complete: true, deleted, failed: [] }),
    "削除しました: 会話 2 件 / プロジェクトの登録 1 件 / 環境変数・シークレット 3 件",
  );
  assert.ok(
    resetResultSummary({ complete: false, deleted: { ...deleted, spaces: 1 }, failed: [] }).startsWith(
      "一部だけ削除しました",
    ),
  );
});

test("見積りの 1 行目は件数・容量・ファイル数を並べる", () => {
  const check: ConversationExportCheck = {
    conversations: 2,
    unavailable: 0,
    folders: [],
    bytes: 2048,
    entries: 12,
    limits: { bytes: 1024, entries: 10 },
    fileName: "a.zip",
    warnings: [],
  };
  assert.equal(exportCheckHeadline(check), "2 件の会話 / 2.0 KB / 12 ファイル");
});

test("上限超過の失敗は、大きいフォルダを大きい順に 3 件まで添える", () => {
  const folder = (label: string, bytes: number) => ({
    label,
    kind: "workspace" as const,
    bytes,
    entries: 1,
    conversations: 1,
  });
  assert.deepEqual(
    largestFolders([folder("a", 1), folder("b", 4), folder("c", 3), folder("d", 2)]).map((item) => item.label),
    ["b", "c", "d"],
  );
  const error = Object.assign(new Error("大きすぎます"), { status: 413, folders: [folder("大", 2048)] });
  assert.equal(exportFailureNote(error), "大きすぎます 大きいフォルダ: 大 (作業フォルダ) 2.0 KB");
  // 413 以外・内訳なしは本文だけ
  assert.equal(exportFailureNote(Object.assign(new Error("忙しい"), { status: 409 })), "忙しい");
  assert.equal(exportFailureNote(Object.assign(new Error("大きすぎます"), { status: 413 })), "大きすぎます");
});

test("会話のエクスポートは、サーバーの 409 と同じ条件で止める", () => {
  const idle = { status: "idle", queueDepth: 0 } as const;
  assert.equal(sessionExportBlockedReason(idle), "");
  assert.notEqual(sessionExportBlockedReason({ ...idle, status: "running" }), "");
  assert.notEqual(sessionExportBlockedReason({ ...idle, status: "compacting" }), "");
  assert.notEqual(sessionExportBlockedReason({ ...idle, queueDepth: 1 }), "");
  assert.notEqual(sessionExportBlockedReason({ ...idle, handoffCleanup: true }), "");
  assert.notEqual(sessionExportBlockedReason({ ...idle, historyCleanup: true }), "");
});
