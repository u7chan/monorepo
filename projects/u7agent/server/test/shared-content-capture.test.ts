// 共有物の撮影の HTTP 契約。公開と同じ除外を通した成果物だけを渡すこと、何も保存しないこと、失敗の分類を検証する。
// ブラウザは使わず、撮影は差し替える（実ブラウザは page-capture.test.ts）。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { AppDb } from "../src/app-db";
import { createSharedContentRoutes } from "../src/routes/shared-contents";
import { createSandboxToolClient, SandboxRequestError, type SandboxPageCaptureClient } from "../src/sandbox/client";
import { createSandboxService } from "../src/sandbox/service";
import { readZipArchive } from "../src/sandbox/zip-read";
import { SharedContentsService } from "../src/shared-contents";

const TOKEN = "shared-capture-test-token";
const IMAGE = new Uint8Array([1, 2, 3]);

async function setup(
  t: test.TestContext,
  options: { capturePage?: SandboxPageCaptureClient["capturePage"]; legacy?: boolean; session?: boolean } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "u7agent-shared-capture-"));
  const cwd = join(root, "work");
  const tempRoot = join(root, "tmp");
  const files = { "index.html": "x", "js/a.js": "1", ".env": "SECRET=1", "notes.md": "n", _headers: "/*\n  X-A: 1" };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(cwd, "app/dist", path, ".."), { recursive: true });
    writeFileSync(join(cwd, "app/dist", path), text);
  }
  for (const dir of [tempRoot, join(root, "store")]) mkdirSync(dir);
  const sandbox = createSandboxService({ token: TOKEN, rootCwd: cwd });
  let listening: (port: number) => void = () => {};
  const port = new Promise<number>((resolve) => (listening = resolve));
  const server = serve({ fetch: sandbox.app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => listening(info.port));
  const client = createSandboxToolClient({ baseUrl: `http://127.0.0.1:${await port}`, token: TOKEN });
  const db = AppDb.open({ storeDir: join(root, "store") });
  const captured: string[][] = [];
  const service = new SharedContentsService({
    store: db.sharedContents,
    sessions: {
      workdirOfId: () => (options.session === false ? undefined : "app"),
      // 実行中でも、外へ公開しない撮影は受け付ける
      busyInWorkdir: () => true,
    },
    workspace: client,
    capabilities: options.legacy ? { getCapabilities: async () => [] } : client,
    pageCapture: {
      capturePage:
        options.capturePage ??
        (async (body) => {
          const path = join(root, "captured.zip");
          writeFileSync(path, new Uint8Array(await new Response(body).arrayBuffer()));
          const { entries } = await readZipArchive(path, { maxBytes: 1024 * 1024, maxEntries: 100 });
          captured.push(entries.map((entry) => entry.name).sort());
          return { image: IMAGE, externalBlocked: true };
        }),
    },
    credentials: { credential: () => null },
    createCloudflare: () => assert.fail("撮影で公開先を呼んではいけない"),
    rootCwd: cwd,
    maskError: (text) => text,
    secretValues: () => [],
    exclusions: { effectiveNames: () => ["notes.md"] },
    tempRoot,
  });
  db.sharedContents.insertSharedContent({
    id: "share",
    sessionId: "s",
    name: "share",
    sourcePath: "app/dist",
    sourceKind: "directory",
    provider: "cloudflare",
    providerAccount: null,
    remoteId: null,
    publicUrl: null,
    status: "published",
    createdAt: 1,
    updatedAt: 1,
    publishedAt: 2,
    stoppedAt: null,
    lastError: null,
  });
  t.after(() => {
    server.close();
    sandbox.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const app = new Hono().post("/:id/capture", createSharedContentRoutes({ sharedContents: service }).captureThumbnail);
  return {
    captured,
    service,
    capture: (id = "share") => app.request(`/${id}/capture`, { method: "POST" }),
    leftovers: () => readdirSync(tempRoot),
  };
}

test("公開と同じ除外と検出を通したファイルだけを撮り、共有物は変えない", async (t) => {
  const env = await setup(t);
  const before = env.service.get("share");
  const response = await env.capture();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-u7agent-external-blocked"), "true");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), IMAGE);
  assert.deepEqual(env.captured, [["index.html", "js/a.js"]]);
  assert.deepEqual(env.service.get("share"), before);
  assert.deepEqual(env.leftovers(), []);
});

test("サンドボックスの失敗を分類して返し、内部の文言は出さず、一時ファイルも残さない", async (t) => {
  for (const [status, expected] of [
    [429, 409],
    [422, 422],
    [504, 504],
    [500, 502],
  ] as const) {
    const env = await setup(t, {
      capturePage: async () => {
        throw new SandboxRequestError("internal detail", status);
      },
    });
    const response = await env.capture();
    assert.equal(response.status, expected, String(status));
    assert.doesNotMatch(await response.text(), /internal detail/);
    assert.deepEqual(env.leftovers(), []);
  }
});

test("会話が無い・対応しないサンドボックス・不明な id では撮らない", async (t) => {
  assert.equal((await (await setup(t, { session: false })).capture()).status, 409);
  assert.equal((await (await setup(t, { legacy: true })).capture()).status, 503);
  assert.equal((await (await setup(t)).capture("missing")).status, 404);
});

test("撮影中の 2 件目は 409 で断り、終わると次を受け付ける", async (t) => {
  let release: () => void = () => {};
  let started: () => void = () => {};
  const running = new Promise<void>((resolve) => (started = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  const env = await setup(t, {
    capturePage: async () => {
      started();
      await gate;
      return { image: IMAGE, externalBlocked: false };
    },
  });
  const first = env.capture();
  await running;
  assert.equal((await env.capture()).status, 409);
  release();
  assert.equal((await first).status, 200);
  assert.equal((await env.capture()).status, 200);
});
