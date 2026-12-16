// POST /v1/dirs/copy。実ファイルシステムを使い、listen せず app.request() で検証する。

import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, readlink, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSandboxService } from "../src/sandbox/service";
import { authHeaders } from "./http-helpers";

const TOKEN = "test-sandbox-token-0123456789abcdef";

type App = ReturnType<typeof createSandboxService>["app"];

const HAS_SYMLINK = (() => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sbx-copy-symlink-check-"));
  try {
    symlinkSync(dir, join(dir, "link"));
    return true;
  } catch {
    return false;
  }
})();
const SYMLINK_SKIP_REASON = "symlinks are not available on this platform";

function makeRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `pi-sbx-${prefix}-`));
}

async function copy(
  app: App,
  body: { from?: unknown; to?: unknown },
): Promise<{ status: number; body: { path?: string; error?: string } }> {
  const response = await app.request("/v1/dirs/copy", {
    method: "POST",
    headers: { ...authHeaders(TOKEN), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as { path?: string; error?: string }) : {} };
}

async function exists(path: string): Promise<boolean> {
  return await lstat(path).then(
    () => true,
    () => false,
  );
}

test("copy duplicates a directory recursively and keeps the source", async () => {
  const root = makeRoot("copy-dir");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  try {
    const source = join(root, ".u7agent", "sessions", "aaaaaaaaaa");
    await mkdir(join(source, "nested"), { recursive: true });
    await writeFile(join(source, "original.txt"), "hello");
    await writeFile(join(source, "nested", "inner.txt"), "inner");

    const copied = await copy(service.app, {
      from: ".u7agent/sessions/aaaaaaaaaa",
      to: ".u7agent/sessions/bbbbbbbbbb",
    });
    assert.equal(copied.status, 200, copied.body.error ?? "");
    assert.deepEqual(copied.body, { path: ".u7agent/sessions/bbbbbbbbbb" });
    const target = join(root, ".u7agent", "sessions", "bbbbbbbbbb");
    assert.equal(await readFile(join(target, "original.txt"), "utf8"), "hello");
    assert.equal(await readFile(join(target, "nested", "inner.txt"), "utf8"), "inner");
    assert.equal(await readFile(join(source, "original.txt"), "utf8"), "hello", "複製元は残る");
    assert.deepEqual((await readdir(join(root, ".u7agent", "sessions"))).sort(), ["aaaaaaaaaa", "bbbbbbbbbb"]);
  } finally {
    service.close();
  }
});

test("copy answers 409 for an existing destination and changes nothing", async () => {
  const root = makeRoot("copy-conflict");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  try {
    const source = join(root, ".u7agent", "sessions", "aaaaaaaaaa");
    const destination = join(root, ".u7agent", "sessions", "bbbbbbbbbb");
    await mkdir(source, { recursive: true });
    await mkdir(destination, { recursive: true });
    await writeFile(join(source, "a.txt"), "source");
    await writeFile(join(destination, "b.txt"), "destination");

    const conflict = await copy(service.app, {
      from: ".u7agent/sessions/aaaaaaaaaa",
      to: ".u7agent/sessions/bbbbbbbbbb",
    });
    assert.equal(conflict.status, 409);
    assert.match(conflict.body.error ?? "", /Already exists/);
    assert.equal(await readFile(join(source, "a.txt"), "utf8"), "source");
    assert.equal(await readFile(join(destination, "b.txt"), "utf8"), "destination");
    assert.deepEqual(await readdir(destination), ["b.txt"], "既存の移動先へマージしない");
  } finally {
    service.close();
  }
});

test("copy validates paths, source kinds and destination parents", async () => {
  const root = makeRoot("copy-invalid");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  try {
    await mkdir(join(root, ".u7agent", "sessions", "aaaaaaaaaa"), { recursive: true });
    await writeFile(join(root, ".u7agent", "sessions", "file.txt"), "file");

    for (const from of ["", ".", "..", ".u7agent/sessions/aaaaaaaaaa/", ".u7agent/../x", "/etc/x"]) {
      const response = await copy(service.app, { from, to: ".u7agent/sessions/bbbbbbbbbb" });
      assert.equal(response.status, 400, `from=${JSON.stringify(from)}`);
    }
    for (const to of ["", ".", "..", ".u7agent/sessions/x/", ".u7agent/../x", "/etc/x"]) {
      const response = await copy(service.app, { from: ".u7agent/sessions/aaaaaaaaaa", to });
      assert.equal(response.status, 400, `to=${JSON.stringify(to)}`);
    }
    const missing = await copy(service.app, {
      from: ".u7agent/sessions/cccccccccc",
      to: ".u7agent/sessions/bbbbbbbbbb",
    });
    assert.equal(missing.status, 404);
    const fileSource = await copy(service.app, {
      from: ".u7agent/sessions/file.txt",
      to: ".u7agent/sessions/bbbbbbbbbb",
    });
    assert.equal(fileSource.status, 400);
    const nestedDestination = await copy(service.app, {
      from: ".u7agent/sessions/aaaaaaaaaa",
      to: ".u7agent/sessions/aaaaaaaaaa/sub",
    });
    assert.equal(nestedDestination.status, 400);
    assert.match(nestedDestination.body.error ?? "", /itself/);
    assert.equal(await exists(join(root, ".u7agent", "sessions", "aaaaaaaaaa", "sub")), false);

    for (const [from, to] of [
      [42, ".u7agent/sessions/bbbbbbbbbb"],
      [".u7agent/sessions/aaaaaaaaaa", 42],
    ] as const) {
      assert.equal((await copy(service.app, { from, to })).status, 400);
    }
  } finally {
    service.close();
  }
});

test("copy preserves symlinks without following them", { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON }, async () => {
  const root = makeRoot("copy-symlink");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  try {
    const source = join(root, ".u7agent", "sessions", "aaaaaaaaaa");
    await mkdir(source, { recursive: true });
    await writeFile(join(source, "original.txt"), "hello");
    await symlink("original.txt", join(source, "link.txt"));

    const copied = await copy(service.app, {
      from: ".u7agent/sessions/aaaaaaaaaa",
      to: ".u7agent/sessions/bbbbbbbbbb",
    });
    assert.equal(copied.status, 200, copied.body.error ?? "");
    const target = join(root, ".u7agent", "sessions", "bbbbbbbbbb");
    assert.equal((await lstat(join(target, "link.txt"))).isSymbolicLink(), true);
    assert.equal(await readlink(join(target, "link.txt")), "original.txt");
    assert.equal(await readFile(join(target, "link.txt"), "utf8"), "hello");
  } finally {
    service.close();
  }
});

test(
  "copy refuses symlinked parents and keeps the real project untouched",
  { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON },
  async () => {
    const root = makeRoot("copy-nofollow");
    const project = join(root, "project");
    await mkdir(join(project, "aaaaaaaaaa"), { recursive: true });
    await writeFile(join(project, "aaaaaaaaaa", "keep.txt"), "project");
    await mkdir(join(root, ".u7agent"), { recursive: true });
    await symlink(project, join(root, ".u7agent", "sessions"));
    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    try {
      const response = await copy(service.app, {
        from: ".u7agent/sessions/aaaaaaaaaa",
        to: ".u7agent/sessions/bbbbbbbbbb",
      });
      assert.equal(response.status, 400);
      assert.match(response.body.error ?? "", /Symbolic links/);
      assert.equal(await exists(join(project, "bbbbbbbbbb")), false, "プロジェクト側へ複製しない");
      assert.equal(await readFile(join(project, "aaaaaaaaaa", "keep.txt"), "utf8"), "project");
      assert.equal((await stat(join(project, "aaaaaaaaaa"))).isDirectory(), true);
    } finally {
      service.close();
    }
  },
);

test("copy protects the skill-sources management area", async () => {
  const root = makeRoot("copy-skill-sources");
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  try {
    await mkdir(join(root, ".u7agent", "sessions", "aaaaaaaaaa"), { recursive: true });
    await mkdir(join(root, ".u7agent", "skill-sources", "managed"), { recursive: true });

    for (const [from, to] of [
      [".u7agent/skill-sources/managed", ".u7agent/sessions/bbbbbbbbbb"],
      [".u7agent/sessions/aaaaaaaaaa", ".u7agent/skill-sources/managed-copy"],
    ]) {
      const response = await copy(service.app, { from, to });
      assert.equal(response.status, 400, `${from} -> ${to}`);
      assert.match(response.body.error ?? "", /管理領域は変更できません/);
    }
  } finally {
    service.close();
  }
});
