// 送信元のアイコンの登録・配信・上限と、アプリ DB での保持を検証する。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { APP_DB_FILENAME, AppDb } from "../src/app-db";
import { APP_DB_SCHEMA_VERSION } from "../src/app-db-schema";
import { createBffApp } from "../src/app";
import { SOURCE_ICON_MAX_BYTES, SOURCE_ICONS_MAX } from "../src/source-icons";
import { jsonBody, jsonPut } from "./http-helpers";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const pngOf = (size: number, fill = 0): Buffer =>
  Buffer.concat([Buffer.from(PNG_SIGNATURE), Buffer.alloc(size - PNG_SIGNATURE.length, fill)]);
const dataUrl = (bytes: Buffer, mime = "image/png"): string => `data:${mime};base64,${bytes.toString("base64")}`;

async function withStore(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "u7agent-source-icons-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const open = (dir: string) => createBffApp({ cwd: "/tmp/project", sessionStoreDir: dir, pi: null, workspace: null });

test("登録した画像を配信し、差し替え・再起動・解除が反映される", async () => {
  await withStore(async (dir) => {
    const first = await open(dir);
    assert.equal((await first.app.request("/api/source-icons/ab12")).status, 404);
    const put = await first.app.request("/api/source-icons/ab12", jsonPut({ icon: dataUrl(pngOf(64)), label: "Muse" }));
    assert.deepEqual([put.status, await jsonBody(put)], [200, { ok: true }]);
    const replaced = pngOf(SOURCE_ICON_MAX_BYTES, 7);
    assert.equal((await first.app.request("/api/source-icons/ab12", jsonPut({ icon: dataUrl(replaced) }))).status, 200);
    await first.close();

    const second = await open(dir);
    const got = await second.app.request("/api/source-icons/ab12");
    assert.equal(got.status, 200);
    assert.equal(got.headers.get("content-type"), "image/png");
    assert.equal(got.headers.get("cache-control"), "no-cache");
    assert.equal(got.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), replaced);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const removed = await second.app.request("/api/source-icons/ab12", { method: "DELETE" });
      assert.deepEqual([removed.status, await jsonBody(removed)], [200, { ok: true }]);
    }
    assert.equal((await second.app.request("/api/source-icons/ab12")).status, 404);
    await second.close();
  });
});

test("対象外の形式・大きさ・id は 400 で保存しない", async () => {
  await withStore(async (dir) => {
    const bff = await open(dir);
    const cases: Array<[string, string]> = [
      ["ab12", dataUrl(pngOf(SOURCE_ICON_MAX_BYTES + 1))],
      ["ab12", dataUrl(Buffer.from("<svg/>"), "image/svg+xml")],
      ["ab12", dataUrl(Buffer.from("not a png"))],
      ["ab12", `${dataUrl(pngOf(64))}=`],
      ["AB-12", dataUrl(pngOf(64))],
      ["a".repeat(33), dataUrl(pngOf(64))],
    ];
    for (const [id, icon] of cases) {
      assert.equal(
        (await bff.app.request(`/api/source-icons/${id}`, jsonPut({ icon }))).status,
        400,
        `${id} ${icon.slice(0, 30)}`,
      );
    }
    assert.equal((await bff.app.request("/api/source-icons/ab12")).status, 404);
    await bff.close();
  });
});

test("上限に達すると新しい id だけを 413 で断り、登録済みの差し替えは通す", async () => {
  await withStore(async (dir) => {
    const bff = await open(dir);
    const put = (id: string) => bff.app.request(`/api/source-icons/${id}`, jsonPut({ icon: dataUrl(pngOf(16)) }));
    for (let index = 0; index < SOURCE_ICONS_MAX; index += 1) assert.equal((await put(`k${index}`)).status, 200);
    assert.equal((await put("extra")).status, 413);
    assert.equal((await put("k0")).status, 200);
    await bff.app.request("/api/source-icons/k1", { method: "DELETE" });
    assert.equal((await put("extra")).status, 200);
    await bff.close();
  });
});

test("別オリジンのページからは登録・解除できず、Origin の無い要求は通す", async () => {
  await withStore(async (dir) => {
    const bff = await open(dir);
    const request = jsonPut({ icon: dataUrl(pngOf(64)) });
    const foreign = { ...request, headers: { "Content-Type": "application/json", Origin: "https://other.example" } };
    assert.equal((await bff.app.request("/api/source-icons/ab12", foreign)).status, 403);
    assert.equal((await bff.app.request("/api/source-icons/ab12", request)).status, 200);
    await bff.close();
  });
});

test("v61 の DB へ表を足し、作り直しでもアイコンを残す", async () => {
  await withStore(async (dir) => {
    const row = { id: "ab12", label: "Muse", mime: "image/png", data: new Uint8Array(pngOf(16)), updatedAt: 1 };
    AppDb.open({ storeDir: dir }).close();
    const setVersion = (sql: string) => {
      const raw = new DatabaseSync(join(dir, APP_DB_FILENAME));
      raw.exec(sql);
      raw.close();
    };
    setVersion("DROP TABLE source_icons; PRAGMA user_version = 61");
    const migrated = AppDb.open({ storeDir: dir });
    migrated.upsertSourceIcon(row);
    migrated.close();

    setVersion(`PRAGMA user_version = ${APP_DB_SCHEMA_VERSION + 1}`);
    const recreated = AppDb.open({ storeDir: dir });
    assert.deepEqual(recreated.getSourceIcon("ab12"), row);
    recreated.close();
  });
});
