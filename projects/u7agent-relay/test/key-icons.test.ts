// キーのアイコンの保存と、u7agent への反映の契約を固定する。
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fitSize } from "../src/client/icon-file";
import { createStore, openDatabase } from "../src/server/db";
import { createUpstreamClient, type FetchLike } from "../src/server/upstream";
import { adminRequest, createHarness, jsonResponse, ORIGIN, seedConnection, SESSION_URL, setupAdmin } from "./harness";

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function png(size = 16, fill = 1): string {
  return `data:image/png;base64,${Buffer.from([...PNG_HEAD, ...Array(size - 8).fill(fill)]).toString("base64")}`;
}

type Call = { method: string; url: string; body: unknown; authorization: string | null };

/** アイコン API の応答を差し替えられる上流。既定は成功。 */
function iconUpstream() {
  const calls: Call[] = [];
  const upstream = {
    calls,
    respond: (): Response | Promise<Response> => jsonResponse({ ok: true }),
    fetchImpl: (async (input, init) => {
      calls.push({
        method: init?.method ?? "GET",
        url: String(input),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
        authorization: new Headers(init?.headers).get("authorization"),
      });

      return upstream.respond();
    }) as FetchLike,
  };

  return upstream;
}

async function withAdmin(
  run: (context: {
    harness: ReturnType<typeof createHarness>;
    upstream: ReturnType<typeof iconUpstream>;
    send: (method: string, path: string, body?: unknown) => Promise<Response>;
  }) => Promise<void>,
) {
  const upstream = iconUpstream();
  const harness = createHarness({ fetchImpl: upstream.fetchImpl });

  try {
    const cookie = await setupAdmin(harness);

    await run({
      harness,
      upstream,
      send: (method, path, body) =>
        adminRequest(harness, path, {
          method,
          headers: { Cookie: cookie },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
    });
  } finally {
    harness.cleanup();
  }
}

describe("キーのアイコン", () => {
  test("発行時のアイコンを保存して u7agent へ送り、一覧には画像を載せない", () =>
    withAdmin(async ({ harness, upstream, send }) => {
      const connection = harness.connections.addFromUrl("会話", SESSION_URL);
      const created = await send("POST", "/api/keys", { name: "Muse", connectionId: connection.id, icon: png() });
      const { key } = (await created.json()) as { key: { id: string; iconUrl: string; iconUploaded: boolean } };

      expect(created.status).toBe(201);
      expect(key.iconUploaded).toBe(true);
      expect(upstream.calls).toEqual([
        {
          method: "PUT",
          url: `${ORIGIN}/api/source-icons/${key.id}`,
          body: { icon: png(), label: "Muse" },
          authorization: null,
        },
      ]);
      expect(await (await send("GET", "/api/state")).text()).not.toContain("base64");

      const image = await send("GET", key.iconUrl);

      expect(image.headers.get("content-type")).toBe("image/png");
      expect(image.headers.get("x-content-type-options")).toBe("nosniff");
      expect(image.headers.get("cache-control")).toBe("no-store");
      expect(Buffer.from(await image.arrayBuffer()).toString("base64")).toBe(png().split(",")[1] ?? "");
    }));

  test("アイコンなしのキーは送信せず、未反映にもしない", () =>
    withAdmin(async ({ harness, upstream, send }) => {
      const { keyId } = seedConnection(harness);

      expect(harness.keys.view(keyId)).toMatchObject({ iconUploaded: true, iconUploadError: null });
      expect(harness.keys.view(keyId)?.iconUrl).toBeUndefined();
      expect((await send("GET", `/api/keys/${keyId}/icon`)).status).toBe(404);
      expect((await send("POST", `/api/keys/${keyId}/icon/reupload`)).status).toBe(404);
      expect((await send("DELETE", `/api/keys/${keyId}`)).status).toBe(204);
      expect(upstream.calls).toEqual([]);
    }));

  test("反映に失敗しても発行は成功し、閉じた code だけを返して再送で回復する", () =>
    withAdmin(async ({ harness, upstream, send }) => {
      const connection = harness.connections.addFromUrl("会話", SESSION_URL);
      upstream.respond = () => jsonResponse({ error: `rejected by ${ORIGIN}` }, 500);

      const created = await send("POST", "/api/keys", { name: "Muse", connectionId: connection.id, icon: png() });
      const body = await created.text();
      const { key } = JSON.parse(body) as { key: { id: string } };

      expect(created.status).toBe(201);
      expect(body).not.toContain(ORIGIN);
      expect(harness.keys.view(key.id)).toMatchObject({ iconUploaded: false, iconUploadError: "upstream_rejected" });

      upstream.respond = () => jsonResponse({ ok: true });

      expect(await (await send("POST", `/api/keys/${key.id}/icon/reupload`)).json()).toMatchObject({
        syncError: null,
        key: { iconUploaded: true, iconUploadError: null },
      });
    }));

  test("成功した後の再送が失敗したら未反映へ戻る", () =>
    withAdmin(async ({ harness, upstream, send }) => {
      const { keyId } = seedConnection(harness);
      await send("PATCH", `/api/keys/${keyId}`, { icon: png() });
      upstream.respond = () => Promise.reject(new TypeError("fetch failed"));

      await send("POST", `/api/keys/${keyId}/icon/reupload`);

      expect(harness.keys.view(keyId)).toMatchObject({ iconUploaded: false, iconUploadError: "upstream_unavailable" });
    }));

  test("この API を持たない上流の 200 を反映済みにしない", () =>
    withAdmin(async ({ harness, upstream, send }) => {
      const { keyId } = seedConnection(harness);
      upstream.respond = () => jsonResponse({});

      await send("PATCH", `/api/keys/${keyId}`, { icon: png() });

      expect(harness.keys.view(keyId)).toMatchObject({ iconUploaded: false, iconUploadError: "upstream_invalid" });
    }));

  test("解除・キーの削除・接続先の削除で u7agent の画像も消す", () =>
    withAdmin(async ({ harness, upstream, send }) => {
      const first = seedConnection(harness);
      const second = harness.keys.create({ name: "B", connectionId: first.connectionId }).key.id;
      const third = harness.keys.create({ name: "C", connectionId: first.connectionId }).key.id;

      for (const id of [first.keyId, second, third]) {
        await send("PATCH", `/api/keys/${id}`, { icon: png() });
      }

      upstream.calls.length = 0;
      expect((await send("PATCH", `/api/keys/${first.keyId}`, { icon: null })).status).toBe(200);
      expect((await send("DELETE", `/api/keys/${second}`)).status).toBe(204);
      expect(await (await send("DELETE", `/api/connections/${first.connectionId}`)).json()).toEqual({ deletedKeys: 2 });

      expect(upstream.calls.map(({ method, url }) => `${method} ${url}`)).toEqual(
        [first.keyId, second, third].map((id) => `DELETE ${ORIGIN}/api/source-icons/${id}`),
      );
    }));

  test("解除が u7agent に届かなくても解除は成功し、届かなかったことを返す", () =>
    withAdmin(async ({ harness, upstream, send }) => {
      const { keyId } = seedConnection(harness);
      await send("PATCH", `/api/keys/${keyId}`, { icon: png() });
      upstream.respond = () => jsonResponse({}, 500);

      const response = await send("PATCH", `/api/keys/${keyId}`, { icon: null });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ syncError: "upstream_rejected" });
      expect(harness.store.getKeyIcon(keyId)).toBeNull();
    }));

  test("送信中に差し替えても、最後に u7agent へ届くのは新しい画像", () =>
    withAdmin(async ({ harness, upstream }) => {
      const { keyId } = seedConnection(harness);
      const gate = Promise.withResolvers<Response>();
      upstream.respond = () => gate.promise;

      const older = harness.icons.set(keyId, png(16, 1));
      await Bun.sleep(0);
      const newer = harness.icons.set(keyId, png(16, 2));
      upstream.respond = () => jsonResponse({}, 500);
      gate.resolve(jsonResponse({ ok: true }));
      await Promise.all([older, newer]);

      expect(upstream.calls.map((call) => (call.body as { icon: string }).icon)).toEqual([png(16, 1), png(16, 2)]);
      expect(harness.keys.view(keyId)).toMatchObject({ iconUploaded: false, iconUploadError: "upstream_rejected" });
    }));

  test("受け付けない画像では何も変えない", () =>
    withAdmin(async ({ harness, upstream, send }) => {
      const { keyId, connectionId } = seedConnection(harness);
      const rejected: [unknown, number][] = [
        ["data:image/svg+xml;base64,PHN2Zy8+", 400],
        ["data:image/webp;base64,AAAA", 400],
        [png().replace("image/png", "image/webp"), 400],
        [`${png()}=`, 400],
        [1, 400],
        [png(8 * 1024 + 1), 413],
      ];

      for (const [icon, status] of rejected) {
        expect((await send("PATCH", `/api/keys/${keyId}`, { icon })).status).toBe(status);
        expect((await send("POST", "/api/keys", { name: "X", connectionId, icon })).status).toBe(status);
      }

      expect((await send("PATCH", `/api/keys/${keyId}`, { name: "別名" })).status).toBe(400);
      expect((await send("PATCH", "/api/keys/missing", { icon: png() })).status).toBe(404);
      expect(harness.keys.list()).toHaveLength(1);
      expect(upstream.calls).toEqual([]);

      expect((await send("PATCH", `/api/keys/${keyId}`, { icon: png(8 * 1024) })).status).toBe(200);
    }));

  test("未ログインでは画像を読めない", async () => {
    const harness = createHarness();

    try {
      const { keyId } = seedConnection(harness);
      harness.store.setKeyIcon(keyId, png(), 1);

      expect((await adminRequest(harness, `/api/keys/${keyId}/icon`)).status).toBe(401);
    } finally {
      harness.cleanup();
    }
  });

  test("key_icons が無い既存の DB を開いても、キーとアイコンを扱える", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "u7agent-relay-test-"));

    try {
      const old = openDatabase(dataDir);
      old.exec(`DROP TABLE key_icons;
        INSERT INTO connections VALUES ('c1', '会話', '${ORIGIN}', '0123456789', 'default', 1, 1);
        INSERT INTO api_keys VALUES ('k1', 'c1', 'Muse', 'ur_', 'hash', 1, NULL, NULL);`);
      old.close();

      const reopened: Database = openDatabase(dataDir);
      const store = createStore(reopened);

      expect(store.getKey("k1")).toMatchObject({ name: "Muse", icon: null });
      store.setKeyIcon("k1", png(), 2);
      reopened.close();

      const again = openDatabase(dataDir);
      expect(createStore(again).getKeyIcon("k1")).toBe(png());
      again.close();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("反映は投稿より短い期限で打ち切る", async () => {
    const upstream = createUpstreamClient({
      iconTimeoutMs: 10,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    });

    await expect(
      upstream.deleteSourceIcon({ origin: ORIGIN, sessionId: "0123456789", spaceId: "default" }, "k1"),
    ).rejects.toMatchObject({ code: "upstream_timeout" });
  });

  test("縮小は縦横比を保ち、小さい画像を引き伸ばさない", () => {
    expect(fitSize(1000, 500, 128)).toEqual({ width: 128, height: 64 });
    expect(fitSize(5000, 1, 128)).toEqual({ width: 128, height: 1 });
    expect(fitSize(40, 20, 128)).toEqual({ width: 40, height: 20 });
  });
});
