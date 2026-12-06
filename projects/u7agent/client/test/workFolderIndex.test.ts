import assert from "node:assert/strict";
import test from "node:test";
import { createWorkFolderIndex } from "../src/lib/workFolderIndex";
import type { FileEntry, FileListing } from "../src/types";

function listing(entries: FileEntry[], truncated = false): FileListing {
  return { path: ".", entries, truncated };
}

function file(name: string, extra: Partial<FileEntry> = {}): FileEntry {
  return { name, type: "file", ...extra };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, ng) => {
    resolve = ok;
    reject = ng;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** 呼び出しごとに応答を手で返せる index。selection は書き換えて会話の切替を再現する */
function harness() {
  const calls: { cwd: string; reply: ReturnType<typeof deferred<FileListing>> }[] = [];
  const selection = { seq: 0 };
  const index = createWorkFolderIndex({
    list: (cwd) => {
      const reply = deferred<FileListing>();
      calls.push({ cwd, reply });
      return reply.promise;
    },
    selectionSeq: () => selection.seq,
  });
  return { index, calls, selection };
}

async function loaded(entries: FileEntry[], options: { truncated?: boolean; excludeNames?: string[] } = {}) {
  const { index, calls } = harness();
  index.setExcludeNames(options.excludeNames ?? []);
  index.refresh("proj");
  calls[0]?.reply.resolve(listing(entries, options.truncated ?? false));
  await flush();
  return index;
}

test("一覧: 直下の通常ファイルだけが候補になり、同名のディレクトリと配下のパスは候補にならない", async () => {
  const index = await loaded([file("a.xlsx"), { name: "d.xlsx", type: "dir" }]);
  assert.deepEqual(index.match("a.xlsx"), { name: "a.xlsx", download: true });
  assert.equal(index.match("d.xlsx"), null);
  assert.equal(index.match("out/a.xlsx"), null);
  assert.equal(index.match("none.xlsx"), null);
});

test("一覧: symlink と除外名は候補のままダウンロードだけ出さず、除外名の更新が反映される", async () => {
  const index = await loaded([file("link.xlsx", { symlink: true }), file("dist"), file("a.xlsx")], {
    excludeNames: ["dist"],
  });
  assert.equal(index.match("link.xlsx")?.download, false);
  assert.equal(index.match("dist")?.download, false);
  assert.equal(index.match("a.xlsx")?.download, true);
  index.setExcludeNames(["a.xlsx"]);
  assert.equal(index.match("a.xlsx")?.download, false);
  assert.equal(index.match("dist")?.download, true);
});

test("一覧: 正規化の表記だけが違う名前は一意なら実名で返し、複数あれば決めない", async () => {
  const decomposed = "Å.xlsx";
  const composed = "Å.xlsx";
  const angstrom = "Å.xlsx";
  const single = await loaded([file(decomposed)]);
  // 字面は NFC でも、開き先とダウンロード先は一覧の実名にする
  assert.equal(single.match(composed)?.name, decomposed);
  const both = await loaded([file(decomposed), file(composed)]);
  assert.equal(both.match(composed)?.name, composed, "完全一致を優先する");
  assert.equal(both.match(decomposed)?.name, decomposed, "完全一致を優先する");
  assert.equal(both.match(angstrom), null, "正規化でしか一致せず候補が複数ならリンクにしない");
});

test("一覧: 打ち切りでは完全一致だけを採り、正規化でしか一致しない名前は付け替えない", async () => {
  const decomposed = "Å.xlsx";
  const truncated = await loaded([file(decomposed)], { truncated: true });
  assert.equal(truncated.match(decomposed)?.name, decomposed);
  assert.equal(truncated.match("Å.xlsx"), null);
});

test("一覧: 後から届いた古い応答は採用しない (応答が逆順に返る)", async () => {
  const { index, calls } = harness();
  index.refresh("proj");
  index.refresh("proj");
  calls[1]?.reply.resolve(listing([file("new.xlsx")]));
  await flush();
  calls[0]?.reply.resolve(listing([file("old.xlsx")]));
  await flush();
  assert.ok(index.match("new.xlsx"));
  assert.equal(index.match("old.xlsx"), null);
});

test("一覧: 要求の後に会話が切り替わっていたら、その応答は採用しない", async () => {
  const { index, calls, selection } = harness();
  index.refresh("proj");
  selection.seq += 1;
  calls[0]?.reply.resolve(listing([file("a.xlsx")]));
  await flush();
  assert.equal(index.match("a.xlsx"), null);
  // 切替の後の取得が届けば採用する
  index.refresh("proj");
  calls[1]?.reply.resolve(listing([file("b.xlsx")]));
  await flush();
  assert.ok(index.match("b.xlsx"));
});

test("一覧: cwd が変わったら捨て、同じ cwd の取り直しの間は直前の値で判定を続ける", async () => {
  const { index, calls } = harness();
  index.refresh("proj-a");
  calls[0]?.reply.resolve(listing([file("a.xlsx")]));
  await flush();
  index.refresh("proj-a");
  assert.ok(index.match("a.xlsx"), "同じ cwd の取り直し中は直前の値を保つ");
  index.refresh("proj-b");
  assert.equal(index.match("a.xlsx"), null, "cwd が変わったら捨てる");
});

test("一覧: A→B→A と戻っても、戻る前の応答 (最初の A を含む) は採用せず、最後の A の応答だけを採る", async () => {
  const { index, calls } = harness();
  index.refresh("proj-a");
  index.refresh("proj-b");
  index.refresh("proj-a");
  calls[0]?.reply.resolve(listing([file("first-a.xlsx")]));
  calls[1]?.reply.resolve(listing([file("b.xlsx")]));
  await flush();
  assert.equal(index.match("first-a.xlsx"), null, "最初の A の応答が、戻った A のものとして採用された");
  assert.equal(index.match("b.xlsx"), null, "B の応答が A の一覧として採用された");
  calls[2]?.reply.resolve(listing([file("a.xlsx")]));
  await flush();
  assert.ok(index.match("a.xlsx"));
  assert.equal(index.match("first-a.xlsx"), null);
});

test("一覧: 取得に失敗しても直前の成功値は捨てず、成功値が無い間だけ候補なしになる", async () => {
  const { index, calls } = harness();
  index.refresh("proj");
  calls[0]?.reply.reject(new Error("offline"));
  await flush();
  assert.equal(index.match("a.xlsx"), null);
  index.refresh("proj");
  calls[1]?.reply.resolve(listing([file("a.xlsx")]));
  await flush();
  index.refresh("proj");
  calls[2]?.reply.reject(new Error("offline"));
  await flush();
  assert.ok(index.match("a.xlsx"));
});

test("一覧: cwd が空なら取得せず、持っていた一覧も捨てる", async () => {
  const { index, calls } = harness();
  index.refresh("proj");
  calls[0]?.reply.resolve(listing([file("a.xlsx")]));
  await flush();
  index.refresh("");
  assert.equal(calls.length, 1);
  assert.equal(index.match("a.xlsx"), null);
});

test("一覧: 変わらなかった名前の候補は同じ参照のまま、変わったときだけ購読者へ知らせる", async () => {
  const { index, calls } = harness();
  let notified = 0;
  index.subscribe(() => {
    notified += 1;
  });
  index.refresh("proj");
  calls[0]?.reply.resolve(listing([file("a.xlsx")]));
  await flush();
  const before = index.match("a.xlsx");
  const afterFirst = notified;
  index.refresh("proj");
  calls[1]?.reply.resolve(listing([file("a.xlsx"), file("b.xlsx")]));
  await flush();
  assert.equal(index.match("a.xlsx"), before, "変わっていない葉の値が変わると再描画される");
  assert.ok(notified > afterFirst, "追加された名前の変化が知らされていない");
  const afterSecond = notified;
  index.refresh("proj");
  calls[2]?.reply.resolve(listing([file("a.xlsx"), file("b.xlsx")]));
  await flush();
  assert.equal(notified, afterSecond, "同じ内容の一覧で知らせている");
});
