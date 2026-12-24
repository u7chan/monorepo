// 共有物ごとの追加除外の下書き。どの共有物への編集か、保存値の破損、入力の検証と、公開を止める条件を固定する。
import assert from "node:assert/strict";
import test from "node:test";
import {
  addShareExtraExcludeName,
  SHARE_EXTRA_MAX_NAMES,
  SHARE_EXTRA_PENDING_NOTE,
  SHARE_EXTRA_RESET_NOTE,
  SHARE_EXTRA_RESOLVING_NOTE,
  shareExtraBlockedReason,
  shareExtraExcludeNames,
  shareExtraResolving,
} from "../src/lib/sharedContentExtraExcludes";

const saved = { id: "a", extraExcludeNames: ["notes.md"] };

test("一覧: 編集していなければ保存値、編集は対象の共有物が同じ間だけ使う", () => {
  assert.deepEqual(shareExtraExcludeNames(null, undefined), []);
  assert.deepEqual(shareExtraExcludeNames(null, saved), ["notes.md"]);
  assert.deepEqual(shareExtraExcludeNames({ targetId: "a", names: [] }, saved), [], "全部外した編集を保存値へ戻さない");
  assert.deepEqual(shareExtraExcludeNames({ targetId: "b", names: ["x"] }, saved), ["notes.md"]);
  assert.equal(shareExtraExcludeNames(null, { id: "a", extraExcludeNames: null }), null);
  assert.deepEqual(shareExtraExcludeNames({ targetId: "a", names: [] }, { id: "a", extraExcludeNames: null }), []);
});

test("一覧: 更新先が決まる前に足した名前は、決まった後も保存値と合わせて残す", () => {
  const draft = { targetId: null, names: ["x", "notes.md"] };
  assert.deepEqual(shareExtraExcludeNames(draft, { id: "a", extraExcludeNames: [] }), ["x", "notes.md"]);
  assert.deepEqual(shareExtraExcludeNames(draft, saved), ["notes.md", "x"]);
  assert.equal(shareExtraExcludeNames(draft, { id: "a", extraExcludeNames: null }), null, "破損を合流で隠さない");
});

test("追加: 空白を落とし、空と重複は無視し、使えない名前は理由を返して足さない", () => {
  assert.deepEqual(addShareExtraExcludeName(["a"], "  b "), { names: ["a", "b"] });
  assert.deepEqual(addShareExtraExcludeName(["a"], "a"), { names: ["a"] });
  assert.deepEqual(addShareExtraExcludeName(["a"], "  "), { names: ["a"] });
  for (const bad of ["index.html", "a/b", "..", "x".repeat(201)]) {
    const result = addShareExtraExcludeName(["a"], bad);
    assert.deepEqual(result.names, ["a"], bad);
    assert.equal(typeof result.error, "string", bad);
  }
  const full = Array.from({ length: SHARE_EXTRA_MAX_NAMES }, (_, index) => `n-${index}`);
  assert.match(addShareExtraExcludeName(full, "more").error ?? "", /100 件まで/);
});

test("公開を止める理由: 更新先が未確定・保存値の破損・追加していない入力", () => {
  const base = { names: [], input: "", resolving: false, primary: "update" } as const;
  assert.equal(shareExtraBlockedReason(base), undefined);
  assert.equal(shareExtraBlockedReason({ ...base, resolving: true }), SHARE_EXTRA_RESOLVING_NOTE);
  assert.equal(shareExtraBlockedReason({ ...base, names: null }), SHARE_EXTRA_RESET_NOTE);
  assert.equal(shareExtraBlockedReason({ ...base, input: "notes.md" }), SHARE_EXTRA_PENDING_NOTE);
  assert.equal(shareExtraBlockedReason({ ...base, names: null, primary: "publishing" }), undefined);
});

test("更新先の未確定: 一覧の取得中と、既存の共有物が更新先になり得る間だけ", () => {
  const base = { listLoading: false, previewLoading: true, sourcePath: null, items: [saved] };
  assert.equal(shareExtraResolving(base), true);
  assert.equal(shareExtraResolving({ ...base, items: [{ id: "b", extraExcludeNames: [] }] }), true);
  assert.equal(shareExtraResolving({ ...base, items: [] }), false);
  assert.equal(shareExtraResolving({ ...base, listLoading: true, items: [] }), true);
  assert.equal(shareExtraResolving({ ...base, previewLoading: false }), false, "プレビューの失敗では塞がない");
  assert.equal(shareExtraResolving({ ...base, sourcePath: "app/dist" }), false, "取り直し中は塞がない");
});
