// /api ルート表のメソッド非依存な契約テスト

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { apiRoutes } from "./routes";

let server!: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  server = Bun.serve({ port: 0, development: false, routes: apiRoutes });
});

afterAll(() => {
  server.stop(true);
});

describe("/api/hello/:name", () => {
  for (const method of ["PUT", "POST", "DELETE"] as const) {
    test(`${method} も GET と同じ JSON を返す`, async () => {
      const response = await fetch(new URL("/api/hello/foo", server.url), { method });

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual({ message: "Hello, foo!" });
    });
  }
});

describe("/api/containers/:id/icon", () => {
  test("GET は :action ルートと衝突せず getContainerIcon へ届く", async () => {
    const previousMock = process.env.USE_MOCK_DATA;
    process.env.USE_MOCK_DATA = "true";
    try {
      const response = await fetch(new URL("/api/containers/does-not-exist/icon", server.url));

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Container not found" });
    } finally {
      if (previousMock === undefined) {
        delete process.env.USE_MOCK_DATA;
      } else {
        process.env.USE_MOCK_DATA = previousMock;
      }
    }
  });
});

describe("/api/self", () => {
  test("GET でモックの portal 自身と新着情報を返す", async () => {
    const previousMock = process.env.USE_MOCK_DATA;
    process.env.USE_MOCK_DATA = "true";
    try {
      const response = await fetch(new URL("/api/self", server.url));

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        canDeploy: true,
        currentTag: "sha-0ff5c111",
        update: {
          latestTag: "sha-0ff5c144",
          isNewer: true,
        },
      });
    } finally {
      if (previousMock === undefined) {
        delete process.env.USE_MOCK_DATA;
      } else {
        process.env.USE_MOCK_DATA = previousMock;
      }
    }
  });
});
