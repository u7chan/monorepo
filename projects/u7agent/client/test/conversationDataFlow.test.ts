// 会話データの状態機械。通信と画面の同期は注入し、段階の遷移と「閉じた後に届いた応答を捨てる」契約だけを固定する。
import assert from "node:assert/strict";
import test from "node:test";
import {
  CONVERSATION_EXPORT_EMPTY_NOTE,
  createConversationData,
  type ConversationDataDeps,
} from "../src/lib/conversationDataFlow";
import type {
  ConversationExportCheck,
  ConversationResetBody,
  ConversationResetCheck,
  ConversationResetResult,
} from "../src/types";

const exportCheck = (conversations: number): ConversationExportCheck => ({
  conversations,
  unavailable: 0,
  folders: [],
  bytes: 1,
  entries: 1,
  limits: { bytes: 10, entries: 10 },
  fileName: "export.zip",
  warnings: [],
});

const resetCheck: ConversationResetCheck = {
  sessions: 2,
  running: 0,
  projects: 0,
  variables: 0,
  spaces: 0,
  sharedContents: 0,
  debugServers: 0,
  orphans: false,
  deletable: true,
};

const body: ConversationResetBody = { scope: "all", deleteSpaces: false };

const deleted = { sessions: 2, projects: 0, variables: 0, spaces: 0 };
const complete: ConversationResetResult = { complete: true, deleted, failed: [] };
const partial: ConversationResetResult = {
  complete: false,
  deleted,
  failed: [{ target: "作業フォルダ・添付", reason: "削除できませんでした" }],
};

function setup(overrides: Partial<ConversationDataDeps> = {}) {
  const calls = {
    downloads: [] as { url: string; name: string }[],
    notes: [] as { text: string; error: boolean }[],
    applied: [] as ConversationResetBody[],
    after: [] as ConversationResetResult[],
    settled: 0,
  };
  const deps: ConversationDataDeps = {
    checkExport: async () => exportCheck(1),
    exportUrl: () => "/export.zip",
    startDownload: (url, name) => calls.downloads.push({ url, name }),
    checkReset: async () => resetCheck,
    applyReset: async (request) => {
      calls.applied.push(request);
      return complete;
    },
    afterReset: async (_request, result) => {
      calls.after.push(result);
    },
    settle: () => {
      calls.settled += 1;
    },
    note: (text, error) => calls.notes.push({ text, error }),
    ...overrides,
  };
  return { data: createConversationData(() => deps), calls };
}

const options = { attachments: true, workspaces: true, projects: false };

test("エクスポートは見積りが通ったときだけ保存を始め、保存名は見積りの値を使う", async () => {
  const { data, calls } = setup();
  await data.exportConversations({ kind: "all" }, options);
  assert.deepEqual(calls.downloads, [{ url: "/export.zip", name: "export.zip" }]);
  assert.equal(data.state().exporting, false);
});

test("書き出せる会話が無いときは保存を始めず、理由を出す", async () => {
  const { data, calls } = setup({ checkExport: async () => exportCheck(0) });
  await data.exportConversations({ kind: "all" }, options);
  assert.deepEqual(calls.downloads, []);
  assert.deepEqual(calls.notes, [{ text: CONVERSATION_EXPORT_EMPTY_NOTE, error: true }]);
});

test("見積りが拒否されたら保存を始めず、サーバーの理由をそのまま出す", async () => {
  const { data, calls } = setup({
    checkExport: async () => {
      throw Object.assign(new Error("実行中・圧縮中・片付け中の会話はエクスポートできません"), { status: 409 });
    },
  });
  await data.exportConversations({ kind: "all" }, options);
  assert.deepEqual(calls.downloads, []);
  assert.equal(calls.notes[0]?.error, true);
  assert.ok(calls.notes[0]?.text.includes("エクスポートできません"));
  assert.equal(data.state().exporting, false);
});

test("見積りの確認中は、保存を二重に始めない", async () => {
  let release: (check: ConversationExportCheck) => void = () => {};
  const { data, calls } = setup({
    checkExport: () => new Promise((resolve) => (release = resolve)),
  });
  const first = data.exportConversations({ kind: "all" }, options);
  await data.exportConversations({ kind: "all" }, options);
  release(exportCheck(1));
  await first;
  assert.equal(calls.downloads.length, 1);
});

test("全削除は見積り → 確認 → 結果の順に進み、結果が届いたら一覧の同期を呼ぶ", async () => {
  const { data, calls } = setup();
  await data.openReset(body);
  assert.deepEqual(data.state().reset, { status: "confirm", body, check: resetCheck, error: "" });
  await data.applyReset();
  assert.deepEqual(calls.applied, [body]);
  assert.deepEqual(calls.after, [complete]);
  assert.deepEqual(data.state().reset, { status: "done", body, check: resetCheck, result: complete });
  data.closeReset();
  assert.equal(data.state().reset.status, "idle");
  assert.equal(calls.settled, 1);
});

test("結果が届いた後の同期の途中で閉じても、切替は同期が終わってから 1 回だけ行う", async () => {
  let finishSync: () => void = () => {};
  const order: string[] = [];
  const { data, calls } = setup({
    afterReset: () =>
      new Promise<void>((resolve) => {
        finishSync = () => {
          order.push("synced");
          resolve();
        };
      }),
    settle: () => order.push("settled"),
  });
  await data.openReset(body);
  const applying = data.applyReset();
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(data.state().reset.status, "done", "同期の最中でも結果は見える");
  data.closeReset();
  assert.deepEqual(order, [], "同期が終わるまで切替えない (消えたスペースを控える前に切替えると空振りする)");
  finishSync();
  await applying;
  await Promise.resolve();
  assert.deepEqual(order, ["synced", "settled"]);
  assert.equal(calls.settled, 0, "既定の settle は差し替えているので呼ばれない");
});

test("同期が失敗しても、閉じたときの切替は行う", async () => {
  const { data, calls } = setup({
    afterReset: async () => {
      throw new Error("一覧を取得できません");
    },
  });
  await data.openReset(body);
  await data.applyReset();
  assert.deepEqual(calls.notes, [{ text: "一覧を取得できません", error: true }]);
  data.closeReset();
  assert.equal(calls.settled, 1);
});

test("見積りの失敗は確認を開かず、理由を出す", async () => {
  const { data, calls } = setup({
    checkReset: async () => {
      throw new Error("サンドボックスに接続できません");
    },
  });
  await data.openReset(body);
  assert.equal(data.state().reset.status, "idle");
  assert.deepEqual(calls.notes, [{ text: "サンドボックスに接続できません", error: true }]);
});

test("実行が拒否されたら確認へ戻り、理由を残す (何も削除されていない)", async () => {
  const { data, calls } = setup({
    applyReset: async () => {
      throw Object.assign(new Error("実行中の公開があります"), { status: 409 });
    },
  });
  await data.openReset(body);
  await data.applyReset();
  assert.deepEqual(data.state().reset, { status: "confirm", body, check: resetCheck, error: "実行中の公開があります" });
  assert.deepEqual(calls.after, []);
  data.closeReset();
  assert.equal(calls.settled, 0);
});

test("一部が残った結果からは、同じ範囲を再実行できる。全部消えた結果からはできない", async () => {
  let attempt = 0;
  const { data, calls } = setup({
    applyReset: async (request) => {
      calls.applied.push(request);
      attempt += 1;
      return attempt === 1 ? partial : complete;
    },
  });
  await data.openReset(body);
  await data.applyReset();
  assert.equal(data.state().reset.status, "done");
  await data.applyReset();
  assert.deepEqual(calls.applied, [body, body]);
  assert.deepEqual(data.state().reset, { status: "done", body, check: resetCheck, result: complete });
  await data.applyReset();
  assert.equal(calls.applied.length, 2);
});

test("一覧の同期が失敗しても結果は残し、失敗を出す", async () => {
  const { data, calls } = setup({
    afterReset: async () => {
      throw new Error("一覧を取得できません");
    },
  });
  await data.openReset(body);
  await data.applyReset();
  assert.equal(data.state().reset.status, "done");
  assert.deepEqual(calls.notes, [{ text: "一覧を取得できません", error: true }]);
});

test("実行中は閉じられず、見積り中に閉じた後に届いた応答は捨てる", async () => {
  let releaseApply: (result: ConversationResetResult) => void = () => {};
  const { data } = setup({ applyReset: () => new Promise((resolve) => (releaseApply = resolve)) });
  await data.openReset(body);
  const applying = data.applyReset();
  data.closeReset();
  assert.equal(data.state().reset.status, "applying");
  releaseApply(complete);
  await applying;
  assert.equal(data.state().reset.status, "done");

  let releaseCheck: (check: ConversationResetCheck) => void = () => {};
  const slow = setup({ checkReset: () => new Promise((resolve) => (releaseCheck = resolve)) });
  const opening = slow.data.openReset(body);
  assert.equal(slow.data.state().reset.status, "checking");
  slow.data.closeReset();
  releaseCheck(resetCheck);
  await opening;
  assert.equal(slow.data.state().reset.status, "idle");
});
