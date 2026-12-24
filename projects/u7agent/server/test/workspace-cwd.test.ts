// rootCwd 相対の作業ディレクトリの正規化と解決。実ファイルシステムは触らない。

import assert from "node:assert/strict";
import test from "node:test";
import { normalizeWorkspacePath, resolveWorkspaceCwd } from "../src/workspace-cwd";

function isBadRequest(error: unknown): boolean {
  return (error as { statusCode?: number }).statusCode === 400;
}

test("normalizes a relative workspace path to a slash-separated form", () => {
  assert.equal(normalizeWorkspacePath("a/b"), "a/b");
  assert.equal(normalizeWorkspacePath("a//b/"), "a/b");
  assert.equal(normalizeWorkspacePath("./a/./b"), "a/b");
  assert.equal(normalizeWorkspacePath("nested/deep/worktree"), "nested/deep/worktree");
  // 空文字は root 自身 (永続化なしのセッションの作業場所)
  assert.equal(normalizeWorkspacePath(""), "");
  assert.equal(normalizeWorkspacePath("."), "");
});

test("rejects absolute paths and parent traversal", () => {
  for (const value of ["/etc", "/", "..", "../outside", "a/../../b", "a/..", "cwd/../.."]) {
    assert.throws(() => normalizeWorkspacePath(value), isBadRequest, value);
  }
});

test("resolves a session cwd against the workspace root", () => {
  assert.deepEqual(resolveWorkspaceCwd("/workspace", "proj/sub"), {
    relative: "proj/sub",
    absolute: "/workspace/proj/sub",
  });
  // 空文字は root 自身
  assert.deepEqual(resolveWorkspaceCwd("/workspace", ""), { relative: "", absolute: "/workspace" });
  assert.throws(() => resolveWorkspaceCwd("/workspace", "../escape"), isBadRequest);
  assert.throws(() => resolveWorkspaceCwd("/workspace", "/etc"), isBadRequest);
});
