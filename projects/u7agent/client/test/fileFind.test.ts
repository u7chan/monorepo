import assert from "node:assert/strict";
import test from "node:test";
import {
  applyFileFindError,
  applyFileFindResult,
  beginFileFind,
  fileFindParentLabel,
  IDLE_FILE_FIND_STATE,
  normalizeFileFindQuery,
} from "../src/lib/fileFind";

const RESULT = {
  path: ".",
  matches: [
    { path: "docs/file-tree.md", name: "file-tree.md", type: "file" as const },
    { path: "files", name: "files", type: "dir" as const },
  ],
  truncated: true,
};

test("normalizeFileFindQuery trims input and treats blank as no query", () => {
  assert.equal(normalizeFileFindQuery("  file-tree  "), "file-tree");
  assert.equal(normalizeFileFindQuery("   \t"), "");
});

test("applyFileFindResult only accepts the loading query and keeps matches and truncation", () => {
  const loading = beginFileFind("file");
  assert.deepEqual(loading, { status: "loading", query: "file" });

  const ready = applyFileFindResult(loading, "file", RESULT);
  assert.deepEqual(ready, {
    status: "ready",
    query: "file",
    matches: RESULT.matches,
    truncated: true,
  });
  // 照合語が変わった後に届いた応答は、表示中の状態を上書きしない
  assert.equal(applyFileFindResult(loading, "tree", RESULT), loading);
  assert.equal(applyFileFindResult(ready, "file", RESULT), ready);
  assert.equal(applyFileFindResult(IDLE_FILE_FIND_STATE, "file", RESULT), IDLE_FILE_FIND_STATE);
});

test("applyFileFindError accepts only the loading query", () => {
  const loading = beginFileFind("file");
  const failed = applyFileFindError(loading, "file", "検索できない");
  assert.deepEqual(failed, { status: "error", query: "file", message: "検索できない" });
  assert.equal(applyFileFindError(loading, "tree", "検索できない"), loading);
  assert.equal(applyFileFindError(failed, "file", "再失敗"), failed);
});

test("fileFindParentLabel omits the parent for root entries and keeps nested directories", () => {
  assert.equal(fileFindParentLabel("file-tree.md"), "");
  assert.equal(fileFindParentLabel("docs/file-tree.md"), "docs");
  assert.equal(fileFindParentLabel("projects/u7agent/docs/file-tree.md"), "projects/u7agent/docs");
});
