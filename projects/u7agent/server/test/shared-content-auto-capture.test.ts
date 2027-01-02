// 公開・更新の成功後の自動撮影。公開した成果物を撮ること、利用者の設定を上書きしないこと、失敗が公開に影響しないことを検証する。
// 撮影と公開先は差し替え、ページと画像はすべて架空のもの（実ブラウザは page-capture.test.ts）。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { AppDb } from "../src/app-db";
import type { CloudflareAssetsApi } from "../src/cloudflare-api";
import { SandboxRequestError, type SandboxPageCaptureClient, type SandboxWorkspaceClient } from "../src/sandbox/client";
import { SANDBOX_PAGE_CAPTURE_CAPABILITY } from "../src/sandbox/protocol";
import { createZipStream } from "../src/sandbox/zip";
import { readZipArchive } from "../src/sandbox/zip-read";
import { SharedContentsService } from "../src/shared-contents";
import { createSharedThumbnailStore } from "../src/shared-thumbnails";
import { png } from "./shared-thumbnail-fixtures";

const AUTO = png({ width: 1280, height: 800 });
const MANUAL = png({ width: 800, height: 500 });

type Capture = SandboxPageCaptureClient["capturePage"];

function setup(
  t: test.TestContext,
  options: {
    capture?: Capture;
    publishAssets?: CloudflareAssetsApi["publishAssets"];
    capabilities?: string[];
    onWrite?: () => Promise<void>;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "u7agent-auto-capture-"));
  const [tempRoot, storeDir, images] = ["tmp", "store", "images"].map((name) => join(root, name)) as [
    string,
    string,
    string,
  ];
  for (const dir of [tempRoot, storeDir, images]) mkdirSync(dir);
  const db = AppDb.open({ storeDir });
  const store = createSharedThumbnailStore(images);
  let page = "v1";
  const captured: string[][] = [];
  const env = {
    capture:
      options.capture ??
      (async (body) => {
        const path = join(root, "captured.zip");
        writeFileSync(path, new Uint8Array(await new Response(body).arrayBuffer()));
        const { entries } = await readZipArchive(path, { maxBytes: 1024 * 1024, maxEntries: 100 });
        captured.push(entries.map((entry) => entry.name).sort());
        return { image: AUTO, externalBlocked: false };
      }),
  } satisfies { capture: Capture };
  const service = new SharedContentsService({
    store: db.sharedContents,
    sessions: { workdirOfId: () => "app", busyInWorkdir: () => false },
    workspace: {
      listFiles: async (path: string) => ({ path, entries: [], truncated: false }),
      downloadEntry: async () => ({
        contentType: "application/zip",
        contentDisposition: "attachment",
        body: createZipStream([
          { name: "index.html", data: Buffer.from(page) },
          { name: "js/a.js", data: Buffer.from("1") },
        ]),
      }),
    } as unknown as SandboxWorkspaceClient,
    capabilities: { getCapabilities: async () => options.capabilities ?? [SANDBOX_PAGE_CAPTURE_CAPABILITY] },
    pageCapture: { capturePage: (body, signal) => env.capture(body, signal) },
    captureRetryMs: 1,
    credentials: { credential: () => ({ accountId: "acc", apiToken: "fictional" }) },
    createCloudflare: () => ({
      getAccountSubdomain: async () => "demo",
      getScriptSubdomain: async () => ({ enabled: true, previewsEnabled: false }),
      setScriptSubdomain: async () => {},
      deleteScript: async () => {},
      publishAssets: options.publishAssets ?? (async () => {}),
    }),
    rootCwd: "/workspace",
    maskError: (text) => text,
    secretValues: () => [],
    exclusions: { effectiveNames: () => [] },
    thumbnails: {
      ...store,
      write: async (...args) => {
        await store.write(...args);
        await options.onWrite?.();
      },
    },
    tempRoot,
  });
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const settled = async (id: string) => {
    for (let i = 0; i < 500; i += 1) {
      if (!service.get(id).thumbnailCapturing && readdirSync(tempRoot).length === 0) return service.get(id);
      await delay(5);
    }
    return assert.fail("自動撮影が終わらない");
  };
  const create = async () => {
    const { id } = await service.create({ sessionId: "s", directory: "dist" });
    await service.waitForIdle(id);
    return id;
  };
  const update = async (id: string) => {
    page += "+";
    await service.publish(id);
    await service.waitForIdle(id);
  };
  return { env, service, captured, settled, create, update, images: () => readdirSync(images) };
}

/** 呼ばれるたびに止まり、`release` で 1 件ずつ進む撮影 */
function gated() {
  const calls: { signal: AbortSignal | undefined; release: () => void }[] = [];
  const capture: Capture = (_body, signal) =>
    new Promise((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
      calls.push({ signal, release: () => resolve({ image: AUTO, externalBlocked: true }) });
    });
  const started = async (count: number) => {
    for (let i = 0; i < 500 && calls.length < count; i += 1) await delay(5);
    assert.equal(calls.length, count);
  };
  return { calls, capture, started };
}

test("公開した成果物を撮って保存する。公開は撮影を待たずに終わり、撮影中であることが分かる", async (t) => {
  const gate = gated();
  const { service, settled, create } = setup(t, { capture: gate.capture });
  const id = await create();
  const published = service.get(id);
  assert.equal(published.status, "published");
  assert.equal(published.thumbnail, null);
  assert.equal(published.thumbnailCapturing, true);
  assert.equal(service.list()[0]?.thumbnailCapturing, true);
  await gate.started(1);
  gate.calls[0]!.release();
  const done = await settled(id);
  assert.equal(done.thumbnail?.width, 1280);
  assert.equal(done.thumbnail?.capture, "partial");
  assert.deepEqual([done.updatedAt, done.publishedAt], [published.updatedAt, published.publishedAt]);
});

test("自動で撮った画像は更新のたびに撮り直し、古い実体を残さない", async (t) => {
  const { settled, create, update, captured, images } = setup(t);
  const id = await create();
  const first = (await settled(id)).thumbnail!;
  await update(id);
  const second = (await settled(id)).thumbnail!;
  assert.ok(second.updatedAt > first.updatedAt);
  assert.equal(second.capture, "full");
  assert.deepEqual(captured, [
    ["index.html", "js/a.js"],
    ["index.html", "js/a.js"],
  ]);
  assert.deepEqual(images(), [`${id}.${second.updatedAt}.png`]);
});

test("利用者が保存した画像と、外した状態は、更新しても変えない", async (t) => {
  const { service, settled, create, update, captured } = setup(t);
  const id = await create();
  await settled(id);
  const manual = await service.setThumbnail(id, MANUAL);
  assert.equal(manual.capture, null);
  await update(id);
  assert.deepEqual((await settled(id)).thumbnail, manual);
  await service.removeThumbnail(id);
  await update(id);
  assert.equal((await settled(id)).thumbnail, null);
  assert.equal(captured.length, 1);
});

test("撮影中に利用者が保存するか外したら、撮影をやめて利用者の設定を残す", async (t) => {
  for (const action of ["set", "remove"] as const) {
    const gate = gated();
    const { service, settled, create, images } = setup(t, { capture: gate.capture });
    const id = await create();
    await gate.started(1);
    const manual = action === "set" ? await service.setThumbnail(id, MANUAL) : await service.removeThumbnail(id);
    assert.equal(service.get(id).thumbnailCapturing, false);
    assert.equal(gate.calls[0]!.signal?.aborted, true);
    assert.deepEqual((await settled(id)).thumbnail, manual ?? null);
    assert.equal(images().length, manual ? 1 : 0);
  }
});

test("撮影中に次の版を公開したら、古い版の撮影をやめて新しい版を撮る", async (t) => {
  const gate = gated();
  const { service, settled, create, update } = setup(t, { capture: gate.capture });
  const id = await create();
  await gate.started(1);
  await update(id);
  assert.equal(gate.calls[0]!.signal?.aborted, true);
  assert.equal(service.get(id).thumbnailCapturing, true);
  await gate.started(2);
  gate.calls[1]!.release();
  assert.equal((await settled(id)).thumbnail?.capture, "partial");
});

test("保存の書き込み中に次の版を公開したら、古い版の画像を残さない", async (t) => {
  let writing: () => void = () => {};
  let resume: () => void = () => {};
  const started = new Promise<void>((resolve) => (writing = resolve));
  const gate = new Promise<void>((resolve) => (resume = resolve));
  const { env, settled, create, update, images } = setup(t, {
    onWrite: () => {
      writing();
      return gate;
    },
  });
  const id = await create();
  await started;
  env.capture = async () => {
    throw new SandboxRequestError("internal detail", 502);
  };
  await update(id);
  resume();
  assert.equal((await settled(id)).thumbnail, null);
  assert.deepEqual(images(), []);
});

test("画像が付く前に外した共有物も、更新で撮らない", async (t) => {
  const gate = gated();
  const { service, settled, create, update } = setup(t, { capture: gate.capture });
  const id = await create();
  await gate.started(1);
  await service.removeThumbnail(id);
  await update(id);
  assert.equal(service.get(id).thumbnailCapturing, false);
  assert.equal((await settled(id)).thumbnail, null);
  assert.equal(gate.calls.length, 1);
});

test("続けて公開したものは 1 件ずつ撮り、その間の手動の撮影は待たせずに断る", async (t) => {
  const gate = gated();
  const { service, settled, create } = setup(t, { capture: gate.capture });
  const [a, b] = [await create(), await create()];
  await gate.started(1);
  await assert.rejects(service.captureThumbnail(a, new AbortController().signal), /別の撮影/);
  await delay(20);
  assert.equal(gate.calls.length, 1);
  gate.calls[0]!.release();
  await gate.started(2);
  gate.calls[1]!.release();
  assert.ok((await settled(a)).thumbnail);
  assert.ok((await settled(b)).thumbnail);
});

test("撮影に失敗しても公開は成功のままで、以前の画像を残す", async (t) => {
  const failures: Capture[] = [
    async () => {
      throw new SandboxRequestError("internal detail", 502);
    },
    // サムネイルとして保存できない画像
    async () => ({ image: new Uint8Array([1, 2, 3]), externalBlocked: false }),
  ];
  for (const failure of failures) {
    const { env, settled, create, update, images } = setup(t);
    const id = await create();
    const { thumbnail } = await settled(id);
    env.capture = failure;
    await update(id);
    const after = await settled(id);
    assert.equal(after.status, "published");
    assert.equal(after.lastError, null);
    assert.deepEqual(after.thumbnail, thumbnail);
    assert.equal(images().length, 1);
  }
});

test("ブラウザの枠が埋まっていたら待って撮り直し、空かなければ諦める", async (t) => {
  let busy = 2;
  let calls = 0;
  const { env, settled, create } = setup(t, {
    capture: async () => {
      calls += 1;
      if (busy-- > 0) throw new SandboxRequestError("busy", 429);
      return { image: AUTO, externalBlocked: false };
    },
  });
  assert.ok((await settled(await create())).thumbnail);
  assert.equal(calls, 3);
  env.capture = async () => {
    throw new SandboxRequestError("busy", 429);
  };
  assert.equal((await settled(await create())).thumbnail, null);
});

test("公開に失敗したとき・再公開だけのとき・対応しないサンドボックスでは撮らない", async (t) => {
  const failed = setup(t, {
    publishAssets: async () => {
      throw new Error("boom");
    },
  });
  await failed.settled(await failed.create());
  assert.equal(failed.captured.length, 0);

  const resumed = setup(t);
  const id = await resumed.create();
  await resumed.settled(id);
  await resumed.service.stop(id);
  await resumed.service.resume(id);
  await resumed.service.waitForIdle(id);
  assert.equal(resumed.service.get(id).thumbnailCapturing, false);
  assert.equal(resumed.captured.length, 1);

  const legacy = setup(t, { capabilities: [] });
  assert.equal((await legacy.settled(await legacy.create())).thumbnail, null);
  assert.equal(legacy.captured.length, 0);
});

test("撮影中に共有物を削除したら、画像も一時ファイルも残さない", async (t) => {
  const gate = gated();
  const { service, create, images } = setup(t, { capture: gate.capture });
  const id = await create();
  await gate.started(1);
  await service.remove(id);
  assert.equal(gate.calls[0]!.signal?.aborted, true);
  await delay(20);
  assert.deepEqual(images(), []);
});
