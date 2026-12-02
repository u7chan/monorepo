// `noFollowParents`: `.u7agent` 配下のように差し替えが他の領域へ波及する対象で、親セグメントの symlink を拒否する。
// 既定は従来どおり root 内の symlink を辿る。実ファイルシステムを使い、listen せず app.request() で検証する。

import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync } from "node:fs";
import { mkdir, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SANDBOX_CAPABILITIES } from "../src/sandbox/protocol";
import { createSandboxService } from "../src/sandbox/service";
import { authHeaders } from "./http-helpers";

const TOKEN = "no-follow-parents-token-0123456789abcdef";

const HAS_SYMLINK = (() => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sbx-nofollow-symlink-check-"));
  try {
    symlinkSync(dir, join(dir, "link"));
    return true;
  } catch {
    return false;
  }
})();
const SYMLINK_SKIP_REASON = "symlinks are not available on this platform";

function makeRoot(): string {
  return mkdtempSync(join(tmpdir(), "pi-sbx-nofollow-"));
}

async function exists(path: string): Promise<boolean> {
  return await stat(path).then(
    () => true,
    () => false,
  );
}

/** `.u7agent/sessions` を、同じ root の別プロジェクトへ向けた symlink に差し替えた root */
async function rootWithSwappedSessions(): Promise<{ root: string; project: string }> {
  const root = makeRoot();
  const project = join(root, "project");
  await mkdir(join(project, "abc0123456"), { recursive: true });
  await writeFile(join(project, "abc0123456", "keep.txt"), "project file");
  await mkdir(join(root, ".u7agent"), { recursive: true });
  await symlink(project, join(root, ".u7agent", "sessions"));
  return { root, project };
}

test("healthz reports the capabilities without authentication", async () => {
  const service = createSandboxService({ token: TOKEN, rootCwd: makeRoot() });
  const response = await service.app.request("/healthz");
  const body = (await response.json()) as { capabilities?: string[] };
  assert.deepEqual(body.capabilities, [...SANDBOX_CAPABILITIES]);
  assert.ok(body.capabilities?.includes("no-follow-parents-v1"));
});

test(
  "delete dir refuses a symlinked parent with noFollowParents and keeps the target",
  { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON },
  async () => {
    const { root, project } = await rootWithSwappedSessions();
    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    const path = encodeURIComponent(".u7agent/sessions/abc0123456");

    const refused = await service.app.request(`/v1/dirs?path=${path}&recursive=true&noFollowParents=true`, {
      method: "DELETE",
      headers: authHeaders(TOKEN),
    });
    assert.equal(refused.status, 400);
    assert.equal(await exists(join(project, "abc0123456", "keep.txt")), true, "プロジェクトの実体は消えない");

    // 既定 (指定なし) は従来どおり root 内の symlink を辿る
    const followed = await service.app.request(`/v1/dirs?path=${path}&recursive=true`, {
      method: "DELETE",
      headers: authHeaders(TOKEN),
    });
    assert.equal(followed.status, 204);
    assert.equal(await exists(join(project, "abc0123456")), false);
  },
);

test("delete dir with noFollowParents still removes a plain directory and treats a missing one as 404", async () => {
  const root = makeRoot();
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  await mkdir(join(root, ".u7agent", "sessions", "abc0123456"), { recursive: true });
  const path = encodeURIComponent(".u7agent/sessions/abc0123456");

  const removed = await service.app.request(`/v1/dirs?path=${path}&recursive=true&noFollowParents=true`, {
    method: "DELETE",
    headers: authHeaders(TOKEN),
  });
  assert.equal(removed.status, 204);
  assert.equal(await exists(join(root, ".u7agent", "sessions", "abc0123456")), false);

  const missing = await service.app.request(`/v1/dirs?path=${path}&recursive=true&noFollowParents=true`, {
    method: "DELETE",
    headers: authHeaders(TOKEN),
  });
  assert.equal(missing.status, 404);
});

test("delete dir rejects a non-normalized path under noFollowParents", async () => {
  const root = makeRoot();
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  for (const path of [".u7agent/../.u7agent/sessions/x", ".u7agent//sessions/x", "/etc/x", "./.u7agent/x"]) {
    const response = await service.app.request(
      `/v1/dirs?path=${encodeURIComponent(path)}&recursive=true&noFollowParents=true`,
      { method: "DELETE", headers: authHeaders(TOKEN) },
    );
    assert.equal(response.status, 400, path);
  }
});

test("noFollowParents must be exactly true when present", async () => {
  const root = makeRoot();
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  for (const query of ["noFollowParents=false", "noFollowParents=1", "noFollowParents=true&noFollowParents=true"]) {
    const response = await service.app.request(`/v1/dirs?path=x&recursive=true&${query}`, {
      method: "DELETE",
      headers: authHeaders(TOKEN),
    });
    assert.equal(response.status, 400, query);
  }
  const check = await service.app.request("/v1/files/download/check?path=x&noFollowParents=yes", {
    headers: authHeaders(TOKEN),
  });
  assert.equal(check.status, 400);
});

test(
  "download check and download refuse a symlinked parent with noFollowParents",
  { skip: !HAS_SYMLINK && SYMLINK_SKIP_REASON },
  async () => {
    const { root } = await rootWithSwappedSessions();
    const service = createSandboxService({ token: TOKEN, rootCwd: root });
    const path = encodeURIComponent(".u7agent/sessions/abc0123456");

    for (const endpoint of ["/v1/files/download/check", "/v1/files/download"]) {
      const refused = await service.app.request(`${endpoint}?path=${path}&exclude=&noFollowParents=true`, {
        headers: authHeaders(TOKEN),
      });
      assert.equal(refused.status, 400, endpoint);
      const followed = await service.app.request(`${endpoint}?path=${path}&exclude=`, {
        headers: authHeaders(TOKEN),
      });
      assert.equal(followed.status, 200, `${endpoint} は指定なしなら従来どおり辿る`);
      await followed.body?.cancel();
    }
  },
);

test("download with noFollowParents serves a plain directory", async () => {
  const root = makeRoot();
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  await mkdir(join(root, ".u7agent", "uploads", "abc0123456"), { recursive: true });
  await writeFile(join(root, ".u7agent", "uploads", "abc0123456", "a.txt"), "hello");

  const check = await service.app.request(
    `/v1/files/download/check?path=${encodeURIComponent(".u7agent/uploads/abc0123456")}&exclude=&noFollowParents=true`,
    { headers: authHeaders(TOKEN) },
  );
  assert.equal(check.status, 200);
  assert.deepEqual(await check.json(), {
    kind: "archive",
    name: "abc0123456.zip",
    bytes: 5,
    entries: 1,
    skipped: [],
  });
});
