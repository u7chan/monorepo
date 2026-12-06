import assert from "node:assert/strict";
import test from "node:test";
import {
  DOWNLOAD_TARGET_CHANGED,
  createWorkspaceDownloader,
  downloadFailureMessage,
} from "../src/lib/workspaceDownload";
import type { FileDownloadCheck } from "../src/types";

/** api/http.ts は import できないので、apiFailureStatus が読む status だけを持つ Error で代える */
function httpFailure(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

const FILE_CHECK: FileDownloadCheck = { kind: "file", name: "月次レポート.xlsx", bytes: 10, entries: 1, skipped: [] };

function setup(check: () => Promise<FileDownloadCheck>) {
  const started: { path: string; name: string }[] = [];
  const downloader = createWorkspaceDownloader({
    check,
    start: (path, name) => {
      started.push({ path, name });
    },
  });
  return { downloader, started };
}

test("ダウンロード: 単体ファイルなら check の保存名で開始する", async () => {
  const { downloader, started } = setup(async () => FILE_CHECK);
  const outcome = await downloader.download("proj/月次レポート.xlsx", () => true);
  assert.deepEqual(outcome, { kind: "started" });
  assert.deepEqual(started, [{ path: "proj/月次レポート.xlsx", name: "月次レポート.xlsx" }]);
});

test("ダウンロード: フォルダへ差し替わっていて check が archive なら、保存を始めずに理由を返す", async () => {
  const { downloader, started } = setup(async () => ({
    ...FILE_CHECK,
    kind: "archive",
    name: "月次レポート.xlsx.zip",
  }));
  const outcome = await downloader.download("proj/月次レポート.xlsx", () => true);
  assert.deepEqual(outcome, { kind: "failed", message: DOWNLOAD_TARGET_CHANGED });
  assert.equal(started.length, 0);
});

test("ダウンロード: check が返った後に切替・対象変更・unmount で失効していたら、保存を始めない", async () => {
  let current = true;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { downloader, started } = setup(async () => {
    await gate;
    return FILE_CHECK;
  });
  const pending = downloader.download("proj/a.xlsx", () => current);
  current = false;
  release();
  assert.deepEqual(await pending, { kind: "discarded" });
  assert.equal(started.length, 0);
});

test("ダウンロード: 同じパスの実行中は二重に開始せず、終われば再び押せる", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { downloader, started } = setup(async () => {
    await gate;
    return FILE_CHECK;
  });
  const first = downloader.download("proj/a.xlsx", () => true);
  assert.deepEqual(await downloader.download("proj/a.xlsx", () => true), { kind: "busy" });
  release();
  assert.deepEqual(await first, { kind: "started" });
  assert.equal(started.length, 1);
  assert.deepEqual(await downloader.download("proj/a.xlsx", () => true), { kind: "started" });
  assert.equal(started.length, 2);
});

test("ダウンロード: 失敗の文言は status で決める (消えた / 上限超過 / 拒否 / 通信失敗)", () => {
  assert.equal(downloadFailureMessage(httpFailure("Path not found", 404)), "ファイルが見つかりません");
  assert.equal(
    downloadFailureMessage(httpFailure("Download is too large", 413)),
    "サイズが上限を超えているためダウンロードできません",
  );
  assert.equal(
    downloadFailureMessage(httpFailure("Symbolic links cannot be downloaded", 400)),
    "このファイルはダウンロードできません",
  );
  assert.equal(
    downloadFailureMessage(new TypeError("Failed to fetch")),
    "ダウンロードを開始できませんでした。もう一度お試しください",
  );
});

test("ダウンロード: check の失敗は理由つきで返し、保存は始めない", async () => {
  const { downloader, started } = setup(async () => {
    throw httpFailure("Path not found", 404);
  });
  assert.deepEqual(await downloader.download("proj/a.xlsx", () => true), {
    kind: "failed",
    message: "ファイルが見つかりません",
  });
  assert.equal(started.length, 0);
});

test("ダウンロード: check が失敗で返っても失効済みなら discarded にし、失敗表示を返さない", async () => {
  let current = true;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { downloader, started } = setup(async () => {
    await gate;
    throw httpFailure("Path not found", 404);
  });
  const pending = downloader.download("proj/a.xlsx", () => current);
  current = false;
  release();
  assert.deepEqual(await pending, { kind: "discarded" });
  assert.equal(started.length, 0);
});
