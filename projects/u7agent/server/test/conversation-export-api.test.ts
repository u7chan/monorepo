// 会話エクスポートの API (BFF)。クエリの検証・スペースの解決・応答ヘッダ・永続化済みの会話の書き出しを、
// 実ファイルの会話ストアと実サンドボックス (app.request 経由の client) で検証する。

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBffApp } from "../src/app";
import { sessionUploadsRel, sessionWorkdirRel } from "../src/app-paths";
import { createSandboxToolClient } from "../src/sandbox/client";
import { createSandboxService } from "../src/sandbox/service";
import { serializeSession, sessionHeaderOf, sessionMetaPath, sessionJsonlPath } from "../src/session-store";
import type { SessionEntryLike, SessionMeta } from "../src/session-store";

const TOKEN = "export-api-token-0123456789abcdef";
const ID = "aaaaaaaaaa";

function persistedMeta(): SessionMeta {
  return {
    version: 1,
    id: ID,
    title: "保存済みの会話",
    createdAt: Date.UTC(2026, 0, 2, 3, 4, 5),
    lastUsedAt: Date.UTC(2026, 0, 2, 4, 4, 5),
    messageCount: 2,
    agentId: "default",
    agent: { id: "default", name: "既定", description: "", toolNames: [] } as unknown as SessionMeta["agent"],
    promptSnapshot: { agent: "snapshot" },
  };
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "u7agent-export-api-root-"));
  const storeDir = mkdtempSync(join(tmpdir(), "u7agent-export-api-store-"));
  const meta = persistedMeta();
  const entries: SessionEntryLike[] = [
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: "t",
      message: { role: "user", content: "こんにちは", timestamp: 1 },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: "t",
      message: { role: "assistant", content: [{ type: "text", text: "保存済みの返答です" }], timestamp: 2 },
    },
  ];
  mkdirSync(join(storeDir, ID), { recursive: true });
  writeFileSync(sessionMetaPath(ID, storeDir), `${JSON.stringify(meta, null, 2)}\n`);
  writeFileSync(sessionJsonlPath(ID, storeDir), serializeSession(sessionHeaderOf(meta, root), entries));
  mkdirSync(join(root, sessionWorkdirRel(ID)), { recursive: true });
  writeFileSync(join(root, sessionWorkdirRel(ID), "note.txt"), "作業メモ");
  mkdirSync(join(root, sessionUploadsRel(ID)), { recursive: true });

  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const client = createSandboxToolClient({
    baseUrl: "http://sandbox.test",
    token: TOKEN,
    fetchImpl: ((url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      service.app.request(String(url), init)) as typeof fetch,
  });
  const bff = await createBffApp({
    cwd: root,
    sessionStoreDir: storeDir,
    pi: null,
    workspace: client,
    capabilitySandbox: client,
  });
  return { ...bff, root, storeDir };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

async function withApp(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const fixture = await setup();
  try {
    await run(fixture);
  } finally {
    await fixture.close();
  }
}

test("一括の check は永続化済みの会話と、実在するフォルダだけを数える", async () => {
  await withApp(async ({ app }) => {
    const response = await app.request("/api/conversations/export/check?scope=all");
    assert.equal(response.status, 200);
    const body = (await response.json()) as { conversations: number; folders: { kind: string }[]; fileName: string };
    assert.equal(body.conversations, 1);
    assert.deepEqual(
      body.folders.map((folder) => folder.kind),
      ["workspace", "uploads"],
    );
    assert.match(body.fileName, /^u7agent-conversations-\d{4}-\d{2}-\d{2}\.zip$/);
  });
});

test("一括エクスポートは ZIP を添付として返し、会話の本文を含む", async () => {
  await withApp(async ({ app }) => {
    const response = await app.request("/api/conversations/export?scope=all");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/zip");
    assert.match(
      response.headers.get("content-disposition") ?? "",
      /^attachment; filename\*=UTF-8''u7agent-conversations-/,
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 2).toString("latin1"), "PK");
    // 保存方式は deflate でも、本文の名前はエントリ名として平文で並ぶ
    assert.ok(bytes.includes(Buffer.from("conversation.md")));
    assert.ok(bytes.includes(Buffer.from("manifest.json")));
  });
});

test("クエリの不正は 400 で、失敗の応答は添付にしない", async () => {
  await withApp(async ({ app }) => {
    for (const query of [
      "",
      "scope=other",
      "scope=all&spaceId=default",
      "scope=space",
      "scope=all&workspaces=yes",
      "scope=all&attachments=true&attachments=false",
    ]) {
      const response = await app.request(`/api/conversations/export?${query}`);
      assert.equal(response.status, 400, query);
      assert.equal(response.headers.get("content-disposition"), null, `${query} の失敗は添付にしない`);
      const check = await app.request(`/api/conversations/export/check?${query}`);
      assert.equal(check.status, 400, `${query} (check)`);
    }
  });
});

test("更新前の画面が選んだプロジェクトのフォルダは、欠けた ZIP を返さずに 400 で案内する", async () => {
  await withApp(async ({ app }) => {
    for (const path of ["/api/conversations/export/check", "/api/conversations/export"]) {
      const refused = await app.request(`${path}?scope=all&projects=true`);
      assert.equal(refused.status, 400, path);
      assert.match(((await refused.json()) as { error: string }).error, /再読み込み/);
      // 更新前の画面は、選んでいなくても projects=false を必ず送る
      const accepted = await app.request(`${path}?scope=all&projects=false`);
      assert.equal(accepted.status, 200, path);
      await accepted.arrayBuffer();
    }
  });
});

test("未知のスペースは 404、不正な ID は 400 にする", async () => {
  await withApp(async ({ app }) => {
    const unknown = await app.request("/api/conversations/export/check?scope=space&spaceId=space-0123456789abcdef");
    assert.equal(unknown.status, 404);
    const malformed = await app.request("/api/conversations/export/check?scope=space&spaceId=nope");
    assert.equal(malformed.status, 400);
    const fine = await app.request("/api/conversations/export/check?scope=space&spaceId=default");
    assert.equal(fine.status, 200);
  });
});

test("単一の会話は spaceId つきで書き出せ、他スペースの指定と未知の会話は 404 にする", async () => {
  await withApp(async ({ app }) => {
    const check = await app.request(`/api/sessions/${ID}/export/check?spaceId=default`);
    assert.equal(check.status, 200);
    const ok = await app.request(`/api/sessions/${ID}/export?spaceId=default`);
    assert.equal(ok.status, 200);
    assert.match(
      decodeURIComponent(ok.headers.get("content-disposition") ?? ""),
      /filename\*=UTF-8''20260102-\d{4}_保存済みの会話_aaaaaaaaaa\.zip/,
    );
    await ok.arrayBuffer();

    const otherSpace = await app.request(`/api/sessions/${ID}/export?spaceId=space-0123456789abcdef`);
    assert.equal(otherSpace.status, 404);
    const missing = await app.request("/api/sessions/dddddddddd/export?spaceId=default");
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get("content-disposition"), null);
  });
});

test("サンドボックスが no-follow-parents を持たないときは 503 にし、応答は添付にしない", async () => {
  const root = mkdtempSync(join(tmpdir(), "u7agent-export-api-old-"));
  const storeDir = mkdtempSync(join(tmpdir(), "u7agent-export-api-old-store-"));
  const meta = persistedMeta();
  mkdirSync(join(storeDir, ID), { recursive: true });
  writeFileSync(sessionMetaPath(ID, storeDir), `${JSON.stringify(meta, null, 2)}\n`);
  writeFileSync(sessionJsonlPath(ID, storeDir), serializeSession(sessionHeaderOf(meta, root), []));
  mkdirSync(join(root, sessionWorkdirRel(ID)), { recursive: true });
  const service = createSandboxService({ token: TOKEN, rootCwd: root });
  const client = createSandboxToolClient({
    baseUrl: "http://sandbox.test",
    token: TOKEN,
    fetchImpl: ((url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      service.app.request(String(url), init)) as typeof fetch,
  });
  const old = await createBffApp({
    cwd: root,
    sessionStoreDir: storeDir,
    pi: null,
    workspace: client,
    capabilitySandbox: { getCapabilities: async () => [] },
  });
  try {
    const response = await old.app.request("/api/conversations/export?scope=all");
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("content-disposition"), null);
    const check = await old.app.request("/api/conversations/export/check?scope=all");
    assert.equal(check.status, 503);
  } finally {
    await old.close();
  }
});
