import { describe, expect, test } from "bun:test";
import type { ContainerIconCache } from "../services/containerIcon";
import type { Container } from "../types/container";
import { getContainerIcon } from "./containerIcons";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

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

describe("getContainerIcon", () => {
  test("存在しないコンテナ ID は 404 を返す", async () => {
    const cache: ContainerIconCache = { resolve: async () => ({ kind: "none" }) };
    const response = await getContainerIcon(
      new Request("http://localhost/api/containers/missing/icon"),
      { id: "missing" },
      async () => [makeContainer()],
      cache,
    );

    expect(response.status).toBe(404);
  });

  test("アイコンが無い場合は 204 と no-store を返す", async () => {
    const cache: ContainerIconCache = { resolve: async () => ({ kind: "none" }) };
    const response = await getContainerIcon(
      new Request("http://localhost/api/containers/abc123/icon"),
      { id: "abc123" },
      async () => [makeContainer({ url: "http://app.example:8004" })],
      cache,
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("アイコン取得時は安全なレスポンスヘッダー付きで 200 を返す", async () => {
    const cache: ContainerIconCache = {
      resolve: async () => ({ kind: "hit", icon: { body: PNG_BYTES, contentType: "image/png" } }),
    };
    const response = await getContainerIcon(
      new Request("http://localhost/api/containers/abc123/icon"),
      { id: "abc123" },
      async () => [makeContainer()],
      cache,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG_BYTES);
  });
});
