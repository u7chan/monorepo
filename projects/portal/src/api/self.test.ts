// portal 自身の稼働確認・セルフデプロイ API のユニットテスト

import { describe, expect, test } from "bun:test";
import { GithubServiceError } from "../services/github";
import { mockImageTags } from "../services/mockData";
import type { Container, ImageTagOption } from "../types/container";
import {
  buildSelfStatus,
  getSelfStatus,
  parseSelfDeploymentRequest,
  postSelfDeployment,
} from "./self";

function portalContainer(overrides: Partial<Container> = {}): Container {
  return {
    id: "000portal123456",
    name: "portal",
    image: "ghcr.io/u7chan/monorepo/portal:sha-old",
    state: "running",
    status: "Up 2 hours",
    ports: [],
    deployTarget: "portal",
    canDeploy: true,
    created: "2026-11-27 10:15:30 +0900 JST",
    ...overrides,
  };
}

const TAGS: ImageTagOption[] = [
  { tag: "sha-new", createdAt: "2026-11-13T13:06:22Z" },
  { tag: "sha-old", createdAt: "2026-11-12T09:00:00Z" },
];

async function withMockMode<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env.USE_MOCK_DATA;
  process.env.USE_MOCK_DATA = "true";
  try {
    return await run();
  } finally {
    if (previous === undefined) {
      delete process.env.USE_MOCK_DATA;
    } else {
      process.env.USE_MOCK_DATA = previous;
    }
  }
}

function selfDeployRequest(body: string, headers: Record<string, string> = {}): Request {
  return new Request("http://portal.example/api/self/deployments", {
    method: "POST",
    headers: {
      Host: "portal.example",
      Origin: "http://portal.example",
      "Content-Type": "application/json",
      ...headers,
    },
    body,
  });
}

describe("buildSelfStatus", () => {
  test("コンテナが見つからないときは canDeploy: false を返す", () => {
    expect(buildSelfStatus(undefined, TAGS)).toEqual({
      canDeploy: false,
      containerId: null,
      currentTag: null,
      update: null,
    });
  });

  test("稼働タグより新しいビルドがあれば isNewer: true で返す", () => {
    expect(buildSelfStatus(portalContainer(), TAGS)).toEqual({
      canDeploy: true,
      containerId: "000portal123456",
      currentTag: "sha-old",
      update: {
        latestTag: "sha-new",
        createdAt: "2026-11-13T13:06:22Z",
        isNewer: true,
      },
    });
  });

  test("最新ビルドが稼働中なら update は null", () => {
    expect(
      buildSelfStatus(portalContainer({ image: "ghcr.io/u7chan/monorepo/portal:sha-new" }), TAGS),
    ).toEqual({
      canDeploy: true,
      containerId: "000portal123456",
      currentTag: "sha-new",
      update: null,
    });
  });

  test("latest タグ稼働時は isNewer: false として最新不変タグを候補に返す", () => {
    expect(
      buildSelfStatus(portalContainer({ image: "ghcr.io/u7chan/monorepo/portal:latest" }), TAGS),
    ).toEqual({
      canDeploy: true,
      containerId: "000portal123456",
      currentTag: "latest",
      update: {
        latestTag: "sha-new",
        createdAt: "2026-11-13T13:06:22Z",
        isNewer: false,
      },
    });
  });

  test("digest 固定のイメージは update を返さない", () => {
    expect(
      buildSelfStatus(
        portalContainer({ image: "ghcr.io/u7chan/monorepo/portal@sha256:abc123" }),
        TAGS,
      ),
    ).toEqual({
      canDeploy: true,
      containerId: "000portal123456",
      currentTag: null,
      update: null,
    });
  });

  test("canDeploy が false なら update は null", () => {
    expect(buildSelfStatus(portalContainer({ canDeploy: false }), TAGS)).toEqual({
      canDeploy: false,
      containerId: "000portal123456",
      currentTag: "sha-old",
      update: null,
    });
  });

  test("deployTarget が portal 以外なら portal イメージでも更新不可にする", () => {
    expect(
      buildSelfStatus(portalContainer({ name: "portfolio", deployTarget: "portfolio" }), TAGS),
    ).toEqual({
      canDeploy: false,
      containerId: "000portal123456",
      currentTag: "sha-old",
      update: null,
    });
  });

  test("イメージが portal 以外の monorepo プロジェクトなら更新不可にする", () => {
    expect(
      buildSelfStatus(
        portalContainer({ image: "ghcr.io/u7chan/monorepo/portfolio:sha-old" }),
        TAGS,
      ),
    ).toEqual({
      canDeploy: false,
      containerId: "000portal123456",
      currentTag: "sha-old",
      update: null,
    });
  });
});

describe("getSelfStatus", () => {
  test("新着のある portal 状態を 200 で返す", async () => {
    const response = await getSelfStatus(
      new Request("http://portal.example/api/self"),
      async () => portalContainer(),
      async () => TAGS,
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      canDeploy: true,
      containerId: "000portal123456",
      currentTag: "sha-old",
      update: {
        latestTag: "sha-new",
        createdAt: "2026-11-13T13:06:22Z",
        isNewer: true,
      },
    });
    expect(typeof body.timestamp).toBe("string");
  });

  test("タグ取得に失敗しても 200 で update: null を返す", async () => {
    const response = await getSelfStatus(
      new Request("http://portal.example/api/self"),
      async () => portalContainer(),
      async () => {
        throw new Error("GitHub is down");
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      canDeploy: true,
      currentTag: "sha-old",
      update: null,
    });
  });

  test("Docker 取得に失敗したら 500 を返す", async () => {
    const response = await getSelfStatus(
      new Request("http://portal.example/api/self"),
      async () => {
        throw new Error("docker is down");
      },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: "Failed to fetch self status" });
  });

  test("deployTarget またはイメージが portal と一致しないときは更新不可を返しタグを取得しない", async () => {
    let tagFetchCount = 0;
    const cases = [
      portalContainer({ name: "portfolio", deployTarget: "portfolio" }),
      portalContainer({ image: "ghcr.io/u7chan/monorepo/portfolio:sha-old" }),
    ];

    for (const mismatched of cases) {
      const response = await getSelfStatus(
        new Request("http://portal.example/api/self"),
        async () => mismatched,
        async () => {
          tagFetchCount += 1;
          return TAGS;
        },
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        canDeploy: false,
        update: null,
      });
    }

    expect(tagFetchCount).toBe(0);
  });

  test("モックモードでは GitHub を呼ばずモックのタグで判定する", async () => {
    await withMockMode(async () => {
      const response = await getSelfStatus(
        new Request("http://portal.example/api/self"),
        async () => portalContainer({ image: "ghcr.io/u7chan/monorepo/portal:sha-0ff5c111" }),
        async () => {
          throw new Error("GitHub must not be called in mock mode");
        },
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        canDeploy: true,
        currentTag: "sha-0ff5c111",
        update: {
          latestTag: mockImageTags[0]?.tag,
          createdAt: mockImageTags[0]?.createdAt,
          isNewer: true,
        },
      });
    });
  });
});

describe("parseSelfDeploymentRequest", () => {
  test("オブジェクト以外は Invalid request body", () => {
    expect(parseSelfDeploymentRequest(null)).toEqual({ ok: false, error: "Invalid request body" });
  });

  test("tag が無ければ required", () => {
    expect(parseSelfDeploymentRequest({})).toEqual({ ok: false, error: "tag is required" });
  });

  test("latest や不正タグは Invalid image tag", () => {
    expect(parseSelfDeploymentRequest({ tag: "latest" })).toEqual({
      ok: false,
      error: "Invalid image tag",
    });
    expect(parseSelfDeploymentRequest({ tag: "bad tag!" })).toEqual({
      ok: false,
      error: "Invalid image tag",
    });
  });

  test("有効なタグを受け付ける", () => {
    expect(parseSelfDeploymentRequest({ tag: "sha-1234567" })).toEqual({
      ok: true,
      tag: "sha-1234567",
    });
  });
});

describe("postSelfDeployment", () => {
  test("別オリジンからのリクエストは 403 を返す", async () => {
    const response = await postSelfDeployment(
      selfDeployRequest(JSON.stringify({ tag: "sha-new" }), { Origin: "http://evil.example" }),
      async () => portalContainer(),
    );

    expect(response.status).toBe(403);
  });

  test("JSON 以外の Content-Type は 415 を返す", async () => {
    const response = await postSelfDeployment(
      selfDeployRequest(JSON.stringify({ tag: "sha-new" }), { "Content-Type": "text/plain" }),
      async () => portalContainer(),
    );

    expect(response.status).toBe(415);
  });

  test("壊れた JSON は 400 を返す", async () => {
    const response = await postSelfDeployment(selfDeployRequest("{not-json"), async () =>
      portalContainer(),
    );

    expect(response.status).toBe(400);
  });

  test("latest タグは 400 で拒否する", async () => {
    const response = await postSelfDeployment(
      selfDeployRequest(JSON.stringify({ tag: "latest" })),
      async () => portalContainer(),
    );

    expect(response.status).toBe(400);
  });

  test("portal コンテナがデプロイ不可なら 409 を返す", async () => {
    const response = await postSelfDeployment(
      selfDeployRequest(JSON.stringify({ tag: "sha-new" })),
      async () => undefined,
    );

    expect(response.status).toBe(409);
  });

  test("deployTarget またはイメージが portal と一致しないときは 409 を返し dispatch しない", async () => {
    const dispatched: Array<[string, string]> = [];
    const cases = [
      portalContainer({ name: "portfolio", deployTarget: "portfolio" }),
      portalContainer({ image: "ghcr.io/u7chan/monorepo/portfolio:sha-old" }),
    ];

    for (const mismatched of cases) {
      const response = await postSelfDeployment(
        selfDeployRequest(JSON.stringify({ tag: "sha-new" })),
        async () => mismatched,
        async (target, tag) => {
          dispatched.push([target, tag]);
          return "https://github.com/u7chan/self-hosted-runner/actions/workflows/manual-deploy.yml";
        },
      );

      expect(response.status).toBe(409);
    }

    expect(dispatched).toEqual([]);
  });

  test("デプロイ可能なら portal target で dispatch して 202 を返す", async () => {
    const dispatched: Array<[string, string]> = [];
    const response = await postSelfDeployment(
      selfDeployRequest(JSON.stringify({ tag: "sha-new" })),
      async () => portalContainer(),
      async (target, tag) => {
        dispatched.push([target, tag]);
        return "https://github.com/u7chan/self-hosted-runner/actions/workflows/manual-deploy.yml";
      },
    );

    expect(response.status).toBe(202);
    expect(dispatched).toEqual([["portal", "sha-new"]]);
    expect(await response.json()).toEqual({
      target: "portal",
      tag: "sha-new",
      workflowUrl:
        "https://github.com/u7chan/self-hosted-runner/actions/workflows/manual-deploy.yml",
    });
  });

  test("GitHub API エラーは status と message を返す", async () => {
    const response = await postSelfDeployment(
      selfDeployRequest(JSON.stringify({ tag: "sha-new" })),
      async () => portalContainer(),
      async () => {
        throw new GithubServiceError("Deploy is not configured.", 503);
      },
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Deploy request failed",
      message: "Deploy is not configured.",
    });
  });
});
