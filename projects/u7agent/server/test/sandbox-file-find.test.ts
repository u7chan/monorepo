// GET /v1/files/find。listen せず app.request() で検証し、実ファイルシステムだけを使う。

import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync } from "node:fs";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSandboxService } from "../src/sandbox/service";
import {
  SANDBOX_MAX_FIND_QUERY_LENGTH,
  SANDBOX_MAX_FIND_RESULTS,
  type SandboxFileFindResult,
} from "../src/sandbox/protocol";
import { findWorkspaceFiles, matchFileFindName } from "../src/sandbox/workspace-files";

const TOKEN = "test-sandbox-token-0123456789abcdef";
const HAS_SYMLINK = (() => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sbx-find-symlink-check-"));
  try {
    symlinkSync(dir, join(dir, "link"));
    return true;
  } catch {
    return false;
  }
})();
const SYMLINK_SKIP_REASON = "symlinks are not available on this platform";

function authHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${TOKEN}` };
}

async function findFiles(
  app: ReturnType<typeof createSandboxService>["app"],
  input: { path?: string; q?: string },
): Promise<{ status: number; body: SandboxFileFindResult & { error?: string } }> {
  const params = new URLSearchParams();
  if (input.path !== undefined) params.set("path", input.path);
  if (input.q !== undefined) params.set("q", input.q);
  const response = await app.request(`/v1/files/find?${params.toString()}`, { headers: authHeaders() });
  return { status: response.status, body: (await response.json()) as SandboxFileFindResult & { error?: string } };
}

async function createFindRoot(prefix: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), prefix));
  await mkdir(join(root, "a", "deep"), { recursive: true });
  await mkdir(join(root, "b"));
  await mkdir(join(root, "find-dir"));
  await mkdir(join(root, ".git"));
  await mkdir(join(root, "node_modules"));
  await writeFile(join(root, "find-0.txt"), "", "utf8");
  await writeFile(join(root, "a", "find-2.txt"), "", "utf8");
  await writeFile(join(root, "a", "deep", "find-3.txt"), "", "utf8");
  await writeFile(join(root, "b", "find-1.txt"), "", "utf8");
  await writeFile(join(root, ".git", "find-git.txt"), "", "utf8");
  await writeFile(join(root, "node_modules", "find-nm.txt"), "", "utf8");
  return root;
}

test("matchFileFindName matches case-insensitively and normalizes NFC", () => {
  assert.equal(matchFileFindName("File-Tree.md", "file-tree"), true);
  assert.equal(matchFileFindName("caf\u00e9.txt", "CAFE\u0301"), true);
  assert.equal(matchFileFindName("notes.md", "tree"), false);
});

test("files find endpoint requires the bearer token", async () => {
  const root = await createFindRoot("pi-sbx-find-auth-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  assert.equal((await service.app.request("/v1/files/find?q=find")).status, 401);
  assert.equal(
    (
      await service.app.request("/v1/files/find?q=find", {
        headers: { Authorization: "Bearer wrong-token-0123456789abcdef" },
      })
    ).status,
    401,
  );
});

test("files find searches recursively breadth-first, matches files and directories, and skips .git and node_modules", async () => {
  const root = await createFindRoot("pi-sbx-find-basic-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const result = await findFiles(service.app, { q: "find" });
  assert.equal(result.status, 200);
  assert.equal(result.body.path, ".");
  assert.equal(result.body.truncated, false);
  assert.deepEqual(result.body.matches, [
    { path: "find-0.txt", name: "find-0.txt", type: "file" },
    { path: "find-dir", name: "find-dir", type: "dir" },
    { path: "a/find-2.txt", name: "find-2.txt", type: "file" },
    { path: "b/find-1.txt", name: "find-1.txt", type: "file" },
    { path: "a/deep/find-3.txt", name: "find-3.txt", type: "file" },
  ]);
  // 大小文字と NFKC ではなく NFC の正規化だけを揃える
  const upper = await findFiles(service.app, { q: "FIND" });
  assert.deepEqual(upper.body.matches, result.body.matches);

  const sub = await findFiles(service.app, { path: "a", q: "find" });
  assert.equal(sub.status, 200);
  assert.equal(sub.body.path, "a");
  assert.deepEqual(
    sub.body.matches.map((match) => match.path),
    ["find-2.txt", "deep/find-3.txt"],
  );

  const resolved = await findFiles(service.app, { path: "a/..", q: "find" });
  assert.equal(resolved.body.path, ".");
});

test("files find matches Unicode file names with NFC", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-find-unicode-"));
  await writeFile(join(root, "caf\u00e9.txt"), "", "utf8");
  await writeFile(join(root, "CAFE.md"), "", "utf8");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const result = await findFiles(service.app, { q: "CAFE\u0301" });
  assert.equal(result.status, 200);
  assert.deepEqual(
    result.body.matches.map((match) => match.name),
    ["caf\u00e9.txt"],
  );
});

test("files find validates the query and the base directory", async () => {
  const root = await createFindRoot("pi-sbx-find-errors-");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });

  for (const q of [undefined, "", "   "]) {
    const result = await findFiles(service.app, q === undefined ? {} : { q });
    assert.equal(result.status, 400);
    assert.match(result.body.error ?? "", /Search query is required/);
  }
  const tooLong = await findFiles(service.app, { q: "a".repeat(SANDBOX_MAX_FIND_QUERY_LENGTH + 1) });
  assert.equal(tooLong.status, 400);
  assert.match(tooLong.body.error ?? "", /Search query is too long/);

  const missing = await findFiles(service.app, { path: "nope/deeper", q: "find" });
  assert.equal(missing.status, 404);
  assert.match(missing.body.error ?? "", /Path not found/);
  for (const outside of ["..", "../..", "/etc"]) {
    const result = await findFiles(service.app, { path: outside, q: "find" });
    assert.equal(result.status, 400, `${outside} must be rejected`);
    assert.match(result.body.error ?? "", /outside the workspace/);
  }
  const file = await findFiles(service.app, { path: "find-0.txt", q: "find" });
  assert.equal(file.status, 400);
  assert.match(file.body.error ?? "", /Not a directory/);
});

test("files find truncates at the result limit", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-sbx-find-limit-"));
  const total = SANDBOX_MAX_FIND_RESULTS + 5;
  for (let index = 0; index < total; index += 1) {
    await writeFile(join(root, `hit-${String(index).padStart(4, "0")}.txt`), "", "utf8");
  }
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const result = await findFiles(service.app, { q: "hit-" });
  assert.equal(result.status, 200);
  assert.equal(result.body.matches.length, SANDBOX_MAX_FIND_RESULTS);
  assert.equal(result.body.truncated, true);
  assert.equal(result.body.matches[0].name, "hit-0000.txt");
  assert.equal(result.body.matches.at(-1)?.name, `hit-${String(SANDBOX_MAX_FIND_RESULTS - 1).padStart(4, "0")}.txt`);
});

test("findWorkspaceFiles stops at the result and visited limits", async () => {
  const root = await createFindRoot("pi-sbx-find-caps-");
  const limited = await findWorkspaceFiles(root, ".", "find", { maxResults: 1 });
  assert.deepEqual(
    limited.matches.map((match) => match.path),
    ["find-0.txt"],
  );
  assert.equal(limited.truncated, true);

  const visited = await findWorkspaceFiles(root, ".", "find", { maxVisited: 4 });
  assert.deepEqual(
    visited.matches.map((match) => match.path),
    ["find-0.txt"],
  );
  assert.equal(visited.truncated, true);
});

test(
  "files find lists symlink matches without traversing them or escaping the root",
  { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON },
  async () => {
    const root = await createFindRoot("pi-sbx-find-symlink-");
    const outside = mkdtempSync(join(tmpdir(), "pi-sbx-find-outside-"));
    await writeFile(join(outside, "find-out.txt"), "", "utf8");
    await symlink(join(root, "a"), join(root, "find-link"));
    await symlink(outside, join(root, "link-outside"));
    await symlink(root, join(root, "loop"));
    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    const result = await findFiles(service.app, { q: "find" });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.matches, [
      { path: "find-0.txt", name: "find-0.txt", type: "file" },
      { path: "find-dir", name: "find-dir", type: "dir" },
      { path: "find-link", name: "find-link", type: "dir", symlink: true },
      { path: "a/find-2.txt", name: "find-2.txt", type: "file" },
      { path: "b/find-1.txt", name: "find-1.txt", type: "file" },
      { path: "a/deep/find-3.txt", name: "find-3.txt", type: "file" },
    ]);
    assert.ok(result.body.matches.every((match) => !match.path.includes("find-out")));
    assert.ok(result.body.matches.every((match) => !match.path.includes("find-link/find-2")));
  },
);
