import { describe, expect, test } from "bun:test";
import type { Container } from "../types/container";
import { createContainerIconCache, discoverContainerIcon, type IconFetcher } from "./containerIcon";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ICO_BYTES = new Uint8Array([0x00, 0x00, 0x01, 0x00]);

function makeContainer(overrides: Partial<Container> = {}): Container {
  return {
    id: "abc123",
    name: "app",
    image: "ghcr.io/u7chan/monorepo/app:sha-1234567",
    state: "running",
    status: "Up 3 days",
    ports: [],
    url: "https://app.example",
    ...overrides,
  };
}

function mockFetcher(routes: Record<string, Response | (() => Response)>): {
  fetcher: IconFetcher;
  calls: string[];
} {
  const calls: string[] = [];
  const fetcher: IconFetcher = async (url) => {
    calls.push(url);
    const handler = routes[url];
    if (!handler) {
      return new Response("not found", { status: 404 });
    }
    return typeof handler === "function" ? handler() : handler.clone();
  };
  return { fetcher, calls };
}

describe("discoverContainerIcon", () => {
  test("manifest の icons（any / 192px）を最優先で取得する", async () => {
    const { fetcher, calls } = mockFetcher({
      "https://app.example": new Response(
        `<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/favicon.ico">`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      ),
      "https://app.example/manifest.webmanifest": new Response(
        JSON.stringify({
          icons: [
            { src: "/maskable.png", sizes: "512x512", purpose: "maskable" },
            { src: "/icon-192.png", sizes: "192x192", purpose: "any" },
          ],
        }),
        { headers: { "Content-Type": "application/manifest+json" } },
      ),
      "https://app.example/icon-192.png": new Response(PNG_BYTES, {
        headers: { "Content-Type": "image/png" },
      }),
    });

    const icon = await discoverContainerIcon("https://app.example", fetcher);

    expect(icon).toEqual({ body: PNG_BYTES, contentType: "image/png" });
    expect(calls).not.toContain("https://app.example/favicon.ico");
  });

  test("manifest が無くても HTML の favicon（非ルートパス）にフォールバックする", async () => {
    const { fetcher } = mockFetcher({
      "https://app.example": new Response(`<link rel="icon" href="/static/favicon.ico">`, {
        headers: { "Content-Type": "text/html" },
      }),
      "https://app.example/static/favicon.ico": new Response(ICO_BYTES, {
        headers: { "Content-Type": "image/x-icon" },
      }),
    });

    const icon = await discoverContainerIcon("https://app.example", fetcher);

    expect(icon).toEqual({ body: ICO_BYTES, contentType: "image/x-icon" });
  });

  test("SPA の 200 HTML 応答をアイコンとして誤採用せず /favicon.ico まで進む", async () => {
    const { fetcher } = mockFetcher({
      "https://app.example": new Response("<html></html>", {
        headers: { "Content-Type": "text/html" },
      }),
      "https://app.example/apple-touch-icon.png": new Response("<html>login</html>", {
        headers: { "Content-Type": "text/html" },
      }),
      "https://app.example/favicon.ico": new Response(ICO_BYTES, {
        headers: { "Content-Type": "image/vnd.microsoft.icon" },
      }),
    });

    const icon = await discoverContainerIcon("https://app.example", fetcher);

    expect(icon).toEqual({ body: ICO_BYTES, contentType: "image/vnd.microsoft.icon" });
  });

  test("同一オリジンのリダイレクトだけ追跡し、別オリジンへのリダイレクトを拒否する", async () => {
    const { fetcher: sameOriginFetcher } = mockFetcher({
      "https://app.example": new Response(null, {
        status: 302,
        headers: { Location: "/login" },
      }),
      "https://app.example/login": new Response(
        `<link rel="apple-touch-icon" href="/apple-touch-icon.png">`,
        { headers: { "Content-Type": "text/html" } },
      ),
      "https://app.example/apple-touch-icon.png": new Response(PNG_BYTES, {
        headers: { "Content-Type": "image/png" },
      }),
    });

    expect(await discoverContainerIcon("https://app.example", sameOriginFetcher)).toEqual({
      body: PNG_BYTES,
      contentType: "image/png",
    });

    const { fetcher: crossOriginFetcher, calls } = mockFetcher({
      "https://app.example": new Response(null, {
        status: 302,
        headers: { Location: "https://other.example/login" },
      }),
      "https://other.example/login": new Response(`<link rel="icon" href="/favicon.ico">`, {
        headers: { "Content-Type": "text/html" },
      }),
    });

    expect(await discoverContainerIcon("https://app.example", crossOriginFetcher)).toBeNull();
    expect(calls).not.toContain("https://other.example/login");
  });

  test("1 MiB を超える画像レスポンスを拒否する", async () => {
    const oversized = new Uint8Array(1024 * 1024 + 1);
    const { fetcher } = mockFetcher({
      "https://app.example": new Response(`<link rel="icon" href="/big.png">`, {
        headers: { "Content-Type": "text/html" },
      }),
      "https://app.example/big.png": new Response(oversized, {
        headers: { "Content-Type": "image/png" },
      }),
    });

    expect(await discoverContainerIcon("https://app.example", fetcher)).toBeNull();
  });

  test("HTML が 401 でも認証外パス (/manifest.webmanifest) から取得する", async () => {
    const { fetcher } = mockFetcher({
      "https://app.example": new Response("unauthorized", { status: 401 }),
      "https://app.example/manifest.webmanifest": new Response(
        JSON.stringify({ icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] }),
        { headers: { "Content-Type": "application/manifest+json" } },
      ),
      "https://app.example/icons/icon-192.png": new Response(PNG_BYTES, {
        headers: { "Content-Type": "image/png" },
      }),
    });

    expect(await discoverContainerIcon("https://app.example", fetcher)).toEqual({
      body: PNG_BYTES,
      contentType: "image/png",
    });
  });

  test("HTTP の URL は取得しない", async () => {
    const { fetcher, calls } = mockFetcher({});
    expect(await discoverContainerIcon("http://app.example", fetcher)).toBeNull();
    expect(calls).toEqual([]);
  });

  test("ネットワークエラー時は同じオリジンへの後続探索を打ち切る", async () => {
    const calls: string[] = [];
    const fetcher: IconFetcher = async (url) => {
      calls.push(url);
      throw new Error("connection timed out");
    };

    expect(await discoverContainerIcon("https://unreachable.example", fetcher)).toBeNull();
    expect(calls).toEqual(["https://unreachable.example"]);
  });

  test("探索全体のタイムアウト予算を超えたら後続リクエストを送らない", async () => {
    let now = 0;
    const { fetcher, calls } = mockFetcher({
      "https://slow.example": () => {
        now = 6000;
        return new Response("not found", { status: 404 });
      },
      "https://slow.example/manifest.webmanifest": () => new Response("not found", { status: 404 }),
    });

    expect(
      await discoverContainerIcon("https://slow.example", fetcher, {
        now: () => now,
        totalTimeoutMs: 6000,
      }),
    ).toBeNull();
    expect(calls).toEqual(["https://slow.example"]);
  });

  test("manifest 候補とアイコン候補の試行回数に上限を設ける", async () => {
    const manifests = Array.from(
      { length: 5 },
      (_, i) => `<link rel="manifest" href="/m${i}.webmanifest">`,
    ).join("");
    const icons = Array.from(
      { length: 8 },
      (_, i) => `<link rel="icon" href="/icon-${i}.png" sizes="192x192">`,
    ).join("");
    const { fetcher, calls } = mockFetcher({
      "https://many.example": new Response(`${manifests}${icons}`, {
        headers: { "Content-Type": "text/html" },
      }),
    });

    expect(await discoverContainerIcon("https://many.example", fetcher)).toBeNull();
    const manifestCalls = calls.filter((url) => url.endsWith(".webmanifest"));
    const iconCalls = calls.filter((url) => url.endsWith(".png") || url.endsWith(".ico"));
    expect(manifestCalls.length).toBe(3);
    expect(iconCalls.length).toBe(6);
  });
});

describe("createContainerIconCache", () => {
  test("取得結果をキャッシュし、期限切れ後に再取得が失敗しても直近の成功を保持する", async () => {
    let now = 1_000_000;
    let calls = 0;
    let shouldFail = false;
    const cache = createContainerIconCache(
      async () => {
        calls++;
        return shouldFail ? null : { body: PNG_BYTES, contentType: "image/png" };
      },
      () => now,
    );

    const running = makeContainer();
    expect(await cache.resolve(running)).toEqual({
      kind: "hit",
      icon: { body: PNG_BYTES, contentType: "image/png" },
    });
    expect(await cache.resolve(running)).toEqual({
      kind: "hit",
      icon: { body: PNG_BYTES, contentType: "image/png" },
    });
    expect(calls).toBe(1);

    now += 61 * 60 * 1000;
    shouldFail = true;
    expect(await cache.resolve(running)).toEqual({
      kind: "hit",
      icon: { body: PNG_BYTES, contentType: "image/png" },
    });
    expect(calls).toBe(2);
  });

  test("停止中コンテナは探索せず、キャッシュ済みならそれを返す", async () => {
    let now = 1_000_000;
    let calls = 0;
    const cache = createContainerIconCache(
      async () => {
        calls++;
        return { body: PNG_BYTES, contentType: "image/png" };
      },
      () => now,
    );

    expect(await cache.resolve(makeContainer({ state: "exited" }))).toEqual({ kind: "none" });
    expect(calls).toBe(0);

    expect(await cache.resolve(makeContainer({ state: "running" }))).toEqual({
      kind: "hit",
      icon: { body: PNG_BYTES, contentType: "image/png" },
    });
    expect(calls).toBe(1);

    now += 2 * 60 * 60 * 1000;
    expect(await cache.resolve(makeContainer({ state: "exited" }))).toEqual({
      kind: "hit",
      icon: { body: PNG_BYTES, contentType: "image/png" },
    });
    expect(calls).toBe(1);
  });

  test("同時リクエストの取得処理を 1 回にまとめる", async () => {
    let calls = 0;
    const cache = createContainerIconCache(async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { body: PNG_BYTES, contentType: "image/png" };
    });

    const target = makeContainer();
    const results = await Promise.all([cache.resolve(target), cache.resolve(target)]);
    expect(calls).toBe(1);
    expect(results).toEqual([
      { kind: "hit", icon: { body: PNG_BYTES, contentType: "image/png" } },
      { kind: "hit", icon: { body: PNG_BYTES, contentType: "image/png" } },
    ]);
  });
});
