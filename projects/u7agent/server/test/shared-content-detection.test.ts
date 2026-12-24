// 共有の危険ファイルの検出。判定ルールと、本物のサンドボックスを通したプレビューと公開の一致を固定する。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { serve } from "@hono/node-server";
import { AppDb } from "../src/app-db";
import type { CloudflareAssetsApi } from "../src/cloudflare-api";
import { createSandboxToolClient } from "../src/sandbox/client";
import { SANDBOX_MAX_HEADER_BYTES } from "../src/sandbox/protocol";
import { createSandboxService, type SandboxServiceOptions } from "../src/sandbox/service";
import { detectDangerousFile } from "../src/shared-content-detection";
import { SharedContentsService } from "../src/shared-contents";
import { authHeaders } from "./http-helpers";

const SANDBOX_TOKEN = "test-sandbox-token-0123456789abcdef";
const MIB = 1024 * 1024;

test("判定は名前だけで、大文字小文字を区別しない。見本と公開鍵は対象にしない", () => {
  const cases: Record<string, string | undefined> = {
    ".env": "env",
    ".ENV": "env",
    "a/b/.env.staging": "env",
    ".env.example.prod": "env",
    ".env.example": undefined,
    "a/.Env.Sample": undefined,
    ".env.template": undefined,
    ".envrc": undefined,
    env: undefined,
    ".env/readme.txt": undefined,
    "server.pem": "private-key",
    "a/SERVER.KEY": "private-key",
    "cert.p12": "private-key",
    "cert.pfx": "private-key",
    id_rsa: "private-key",
    "keys/id_ed25519": "private-key",
    "id_rsa.pub": undefined,
    "keyboard.js": undefined,
    "server.key.txt": undefined,
    ".netrc": "credentials",
    "home/.git-credentials": "credentials",
    "index.html": undefined,
  };
  for (const [path, reason] of Object.entries(cases)) assert.equal(detectDangerousFile(path), reason, path);
});

/** 本物のサンドボックスと DB につなぐ。`legacy` は capability を返さない (中身ごと送る) 旧版を表す */
async function fixture(input: {
  files: Record<string, string | number>;
  legacy?: boolean;
  exclude?: string[];
  sandbox?: Partial<SandboxServiceOptions>;
}) {
  const root = mkdtempSync(join(tmpdir(), "u7agent-detection-"));
  const cwd = join(root, "workspace");
  for (const [path, content] of Object.entries(input.files)) {
    const target = join(cwd, "app/dist", path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, typeof content === "string" ? content : "");
    if (typeof content === "number") truncateSync(target, content);
  }
  const sandbox = createSandboxService({ token: SANDBOX_TOKEN, rootCwd: cwd, ...input.sandbox });
  let listening: (port: number) => void = () => {};
  const port = new Promise<number>((resolve) => (listening = resolve));
  const server = serve(
    {
      fetch: sandbox.app.fetch,
      port: 0,
      hostname: "127.0.0.1",
      serverOptions: { maxHeaderSize: SANDBOX_MAX_HEADER_BYTES },
    },
    (info) => listening(info.port),
  );
  const client = createSandboxToolClient({ baseUrl: `http://127.0.0.1:${await port}`, token: SANDBOX_TOKEN });
  mkdirSync(join(root, "store"));
  const db = AppDb.open({ storeDir: join(root, "store") });
  const published: string[][] = [];
  const service = new SharedContentsService({
    store: db.sharedContents,
    sessions: { workdirOfId: () => "app", projectCwdOfId: () => undefined, busyInWorkdir: () => false },
    workspace: client,
    planSandbox: client,
    capabilities: input.legacy ? { getCapabilities: async () => [] } : client,
    credentials: { credential: () => ({ accountId: "a".repeat(32), apiToken: "cf-test-token-0123456789" }) },
    createCloudflare: () =>
      ({
        getAccountSubdomain: async () => "demo",
        publishAssets: async (_script, assets) => {
          published.push(assets.map((asset) => asset.path).sort());
        },
      }) as Partial<CloudflareAssetsApi> as CloudflareAssetsApi,
    rootCwd: cwd,
    maskError: (text) => text,
    secretValues: () => [],
    exclusions: { effectiveNames: () => input.exclude ?? [] },
  });
  return {
    service,
    client,
    sandboxGet: (path: string) => sandbox.app.request(path, { headers: authHeaders(SANDBOX_TOKEN) }),
    published,
    preview: (releasedPaths?: string[]) =>
      service.preview({ sessionId: "s", directory: "dist", ...(releasedPaths ? { releasedPaths } : {}) }),
    publish: async (releasedPaths?: string[]) => {
      const input = { sessionId: "s", directory: "dist", ...(releasedPaths ? { releasedPaths } : {}) };
      const { id } = await service.create(input);
      await service.waitForIdle(id);
      return service.get(id);
    },
    close: () => {
      server.close();
      sandbox.close();
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("プレビューは検出したファイルを件数・サイズ・一覧に含めず、解除済みは含める", async () => {
  const env = await fixture({
    files: { "index.html": "hello", ".env": 30 * MIB, "a/demo.key": 26 * MIB, "b/demo.key": "secret", "c.pem": "pem" },
    exclude: ["c.pem"],
  });
  try {
    const found = await env.preview();
    assert.deepEqual([found.entries, found.bytes, found.problems], [3, 5, []]);
    assert.deepEqual(found.files, [{ name: "index.html", size: 5 }]);
    assert.deepEqual(found.dangerous, {
      checked: true,
      files: [
        { path: "a/demo.key", reason: "private-key" },
        { path: "b/demo.key", reason: "private-key" },
        { path: ".env", reason: "env" },
      ],
      truncated: false,
      released: [],
    });

    // 解除は検出だけに効く。共通の除外に当たる c.pem は解除しても載らない
    const released = await env.preview(["b/demo.key", "c.pem", "B/demo.key"]);
    assert.deepEqual([released.entries, released.bytes], [4, 11]);
    assert.deepEqual(released.dangerous.released, [{ path: "b/demo.key", reason: "private-key" }]);
    assert.equal((await env.preview(["a/demo.key"])).oversizeFiles.length, 1, "解除したファイルは上限も数える");

    assert.equal((await env.publish(["b/demo.key", "c.pem"])).status, "published");
    assert.deepEqual(env.published, [["b/demo.key", "index.html"]]);
  } finally {
    env.close();
  }
});

test("検出したファイルが合計サイズ・件数の上限を超えさせても、プレビューと公開の両方が通る", async () => {
  const env = await fixture({
    files: { "index.html": "hello", "a.pem": 60 * MIB, "b.pem": 60 * MIB, "c.pem": "x" },
    sandbox: { maxArchiveEntries: 1 },
  });
  try {
    const preview = await env.preview();
    assert.deepEqual([preview.limited, preview.entries, preview.bytes], [false, 1, 5]);
    const done = await env.publish();
    assert.equal(done.status, "published", done.lastError ?? "");
    assert.deepEqual(env.published, [["index.html"]]);
    assert.equal(done.autoExcluded?.files.length, 3);
  } finally {
    env.close();
  }
});

test("一覧の上限より後ろにあるファイルも、共通の除外が空でも公開しない", async () => {
  const files: Record<string, string> = { "index.html": "x", "zz/.env": "x" };
  for (let index = 0; index < 550; index += 1) files[`a/${String(index).padStart(3, "0")}.txt`] = "x";
  for (const legacy of [false, true]) {
    const env = await fixture({ files, legacy });
    try {
      const preview = await env.preview();
      assert.equal(preview.truncated, true);
      assert.deepEqual(
        [preview.dangerous.checked, preview.dangerous.files.map((file) => file.path)],
        legacy ? [false, []] : [true, ["zz/.env"]],
      );
      const done = await env.publish();
      assert.deepEqual(done.autoExcluded?.files, [{ path: "zz/.env", reason: "env" }], `legacy: ${legacy}`);
      assert.equal(env.published[0].length, 551);
      assert.equal(env.published[0].includes("zz/.env"), false);
    } finally {
      env.close();
    }
  }
});

test("検出したファイルが記録の上限を超えても全部落とし、打ち切ったことを残す", async () => {
  const files: Record<string, string> = { "index.html": "x" };
  for (let index = 0; index < 130; index += 1) files[`${index}.key`] = "x";
  for (const legacy of [false, true]) {
    const env = await fixture({ files, legacy });
    try {
      if (!legacy) assert.equal((await env.preview()).dangerous.truncated, true);
      const done = await env.publish();
      assert.deepEqual([done.autoExcluded?.files.length, done.autoExcluded?.truncated], [100, true]);
      assert.deepEqual(env.published, [["index.html"]]);
    } finally {
      env.close();
    }
  }
});

test("件数と長さの上限いっぱいの除外名と解除パスを、1 要求で送れる", async () => {
  const env = await fixture({ files: { "index.html": "x" } });
  try {
    const names = Array.from({ length: 200 }, (_, index) => `${"あ".repeat(196)}${1000 + index}`);
    const releasedPaths = Array.from({ length: 100 }, (_, index) => `${"い".repeat(1020)}${1000 + index}`);
    const plan = await env.client.planDownload("app/dist", names, undefined, { releasedPaths });
    assert.equal(plan.entries, 1);
  } finally {
    env.close();
  }
});

test("検出を頼まないダウンロードは、危険な名前のファイルもそのまま渡す", async () => {
  const env = await fixture({ files: { "index.html": "x", ".env": "KEY=1" } });
  try {
    const plan = await env.client.planDownload("app/dist", []);
    assert.deepEqual([plan.entries, plan.bytes, plan.dangerous], [2, 6, undefined]);
    for (const route of ["download", "download/plan"]) {
      const get = async (query: string) =>
        (await env.sandboxGet(`/v1/files/${route}?path=app/dist&exclude=&detectDangerous=${query}`)).status;
      assert.deepEqual([await get("true"), await get("1"), await get("true&release=../x")], [200, 400, 400], route);
    }
  } finally {
    env.close();
  }
});
