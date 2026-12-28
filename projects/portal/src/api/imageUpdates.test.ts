// 新着イメージ判定 API の対象・キャッシュ・レスポンス契約のユニットテスト

import { describe, expect, test } from "bun:test";
import type { ImageSource } from "../lib/image";
import { mockImageTags } from "../services/mockData";
import type { Container, ImageTagOption } from "../types/container";
import {
  collectImageUpdates,
  createTagCache,
  getImageUpdates,
  type ContainerLoader,
  type TagLoader,
} from "./imageUpdates";

function container(overrides: Partial<Container> = {}): Container {
  return {
    id: "abc123",
    name: "app",
    image: "ghcr.io/u7chan/monorepo/app:sha-1234567",
    state: "running",
    status: "Up 1 hour",
    ports: [],
    canDeploy: true,
    deployTarget: "app",
    ...overrides,
  };
}

function loaderFor(...items: Container[]): ContainerLoader {
  return async () => items;
}

function tagsFor(tags: ImageTagOption[]): TagLoader {
  return async () => tags;
}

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

const TAGS: ImageTagOption[] = [
  { tag: "sha-new", createdAt: "2026-11-13T13:06:22Z" },
  { tag: "manual-new", createdAt: "2026-11-13T13:06:22Z" },
  { tag: "sha-old", createdAt: "2026-11-12T09:00:00Z" },
];

function updatesRequest(
  loadContainers: ContainerLoader,
  loadTags: TagLoader = tagsFor(TAGS),
): Promise<Response> {
  return getImageUpdates(
    new Request("http://portal.example/api/image-updates"),
    loadContainers,
    loadTags,
  );
}

describe("collectImageUpdates", () => {
  // docker ps の CreatedAt の形。NOW より 2 日前で、一覧の最長の古さ（5 分）より十分前。
  const OLD_CREATED = "2026-11-27 10:15:30 +0900 JST";
  const NOW = Date.parse("2026-11-29T03:00:00Z");
  const tagsByProject = new Map<string, readonly ImageTagOption[]>([["monorepo:app", TAGS]]);

  test("稼働中のタグより新しいビルドがあれば、そのタグと日時を返す", () => {
    const containers = [container({ image: "ghcr.io/u7chan/monorepo/app:sha-old" })];

    expect(collectImageUpdates(containers, tagsByProject)).toEqual([
      {
        containerId: "abc123",
        latestTag: "sha-new",
        createdAt: "2026-11-13T13:06:22Z",
      },
    ]);
  });

  test("最新のビルドが動いていれば返さない", () => {
    const containers = [container({ image: "ghcr.io/u7chan/monorepo/app:sha-new" })];

    expect(collectImageUpdates(containers, tagsByProject)).toEqual([]);
  });

  test("現在のタグが一覧にあれば、コンテナが古くても、そのタグの作成日時との比較だけで決める", () => {
    const containers = [
      container({
        id: "running-latest",
        image: "ghcr.io/u7chan/monorepo/app:sha-new",
        created: OLD_CREATED,
      }),
      container({
        id: "running-old",
        image: "ghcr.io/u7chan/monorepo/app:sha-old",
        created: OLD_CREATED,
      }),
    ];

    expect(collectImageUpdates(containers, tagsByProject, NOW)).toEqual([
      { containerId: "running-old", latestTag: "sha-new", createdAt: "2026-11-13T13:06:22Z" },
    ]);
  });

  test("Deploy を出さないコンテナは、新しいビルドがあっても返さない", () => {
    const containers = [
      container({ canDeploy: false, image: "ghcr.io/u7chan/monorepo/app:sha-old" }),
    ];

    expect(collectImageUpdates(containers, tagsByProject)).toEqual([]);
  });

  test("monorepo 外のイメージは返さない", () => {
    const containers = [container({ image: "nginx:alpine" })];

    expect(collectImageUpdates(containers, tagsByProject)).toEqual([]);
  });

  test("latest や digest 参照は、どのビルドか分からないので返さない", () => {
    const containers = [
      container({
        id: "latest",
        image: "ghcr.io/u7chan/monorepo/app:latest",
        created: OLD_CREATED,
      }),
      container({
        id: "digest",
        image: "ghcr.io/u7chan/monorepo/app@sha256:abc123",
        created: OLD_CREATED,
      }),
      container({
        id: "tagged-digest",
        image: "ghcr.io/u7chan/monorepo/app:sha-old@sha256:abc123",
        created: OLD_CREATED,
      }),
    ];

    expect(collectImageUpdates(containers, tagsByProject, NOW)).toEqual([]);
  });

  describe("現在のタグが世代の保持で一覧から消えているとき", () => {
    const gone = (overrides: Partial<Container> = {}) =>
      container({
        image: "ghcr.io/u7chan/monorepo/app:sha-gone",
        ...overrides,
      });
    const latest = {
      containerId: "abc123",
      latestTag: "sha-new",
      createdAt: "2026-11-13T13:06:22Z",
    };

    test("一覧の取得より前に作られたコンテナは、一覧の最新を新着として返す", () => {
      expect(collectImageUpdates([gone({ created: OLD_CREATED })], tagsByProject, NOW)).toEqual([
        latest,
      ]);
    });

    test("ISO 8601 の作成日時でも判定する", () => {
      expect(
        collectImageUpdates([gone({ created: "2026-11-27T01:15:30Z" })], tagsByProject, NOW),
      ).toEqual([latest]);
    });

    test("一覧の最長の古さ以内に作られたコンテナは、新しいタグで動いている可能性があるので返さない", () => {
      const justCreated = new Date(NOW - 60 * 1000).toISOString();

      expect(collectImageUpdates([gone({ created: justCreated })], tagsByProject, NOW)).toEqual([]);
    });

    test("作成日時が無い、または読めないコンテナは返さない", () => {
      const containers = [
        gone({ id: "missing" }),
        gone({ id: "empty", created: "" }),
        gone({ id: "broken", created: "yesterday-ish" }),
      ];

      expect(collectImageUpdates(containers, tagsByProject, NOW)).toEqual([]);
    });

    test("一覧が空なら返さない", () => {
      const empty = new Map<string, readonly ImageTagOption[]>([["monorepo:app", []]]);

      expect(collectImageUpdates([gone({ created: OLD_CREATED })], empty, NOW)).toEqual([]);
    });

    test("一覧の日時を読めなければ返さない", () => {
      const undated = new Map<string, readonly ImageTagOption[]>([
        ["monorepo:app", [{ tag: "sha-new" }, { tag: "sha-bad", createdAt: "not-a-date" }]],
      ]);

      expect(collectImageUpdates([gone({ created: OLD_CREATED })], undated, NOW)).toEqual([]);
    });
  });

  test("タグが取れなかった project は、その project のコンテナだけ返さない", () => {
    const containers = [
      container({ id: "app", image: "ghcr.io/u7chan/monorepo/app:sha-old" }),
      container({ id: "other", name: "other", image: "ghcr.io/u7chan/monorepo/other:sha-old" }),
    ];

    expect(collectImageUpdates(containers, tagsByProject)).toEqual([
      {
        containerId: "app",
        latestTag: "sha-new",
        createdAt: "2026-11-13T13:06:22Z",
      },
    ]);
  });

  test("LiteLLM は安定版 semver で新着を判定し、古い系統の後発バックポートでは新着を出さない", () => {
    const releaseTags: ImageTagOption[] = [
      { tag: "v1.115.1", createdAt: "2026-12-25T02:10:08Z" },
      { tag: "v1.114.3", createdAt: "2026-12-25T01:55:02Z" },
      { tag: "v1.108.36", createdAt: "2026-12-26T00:00:00Z" },
    ];
    const bySource = new Map<string, readonly ImageTagOption[]>([
      ["github-release:BerriAI/litellm", releaseTags],
    ]);
    const containers = [
      container({
        id: "old",
        name: "litellm",
        deployTarget: "litellm",
        image: "ghcr.io/berriai/litellm:v1.114.3",
      }),
      container({
        id: "current",
        name: "litellm",
        deployTarget: "litellm",
        image: "ghcr.io/berriai/litellm:v1.115.1",
      }),
      container({
        id: "ahead",
        name: "litellm",
        deployTarget: "litellm",
        image: "ghcr.io/berriai/litellm:v1.120.0",
        created: OLD_CREATED,
      }),
    ];

    expect(collectImageUpdates(containers, bySource, NOW)).toEqual([
      {
        containerId: "old",
        latestTag: "v1.115.1",
        createdAt: "2026-12-25T02:10:08Z",
      },
    ]);
  });

  test("LiteLLM のプレリリースや可変タグは、一覧に無くコンテナが古くても新着を出さない", () => {
    const bySource = new Map<string, readonly ImageTagOption[]>([
      ["github-release:BerriAI/litellm", [{ tag: "v1.115.1", createdAt: "2026-12-25T02:10:08Z" }]],
    ]);
    const containers = ["v1.116.0-rc.1", "main-stable", "main-latest"].map((tag) =>
      container({
        id: tag,
        name: "litellm",
        deployTarget: "litellm",
        image: `ghcr.io/berriai/litellm:${tag}`,
        created: OLD_CREATED,
      }),
    );

    expect(collectImageUpdates(containers, bySource, NOW)).toEqual([]);
  });
});

describe("createTagCache", () => {
  const APP: ImageSource = { kind: "monorepo", project: "app" };
  const OTHER: ImageSource = { kind: "monorepo", project: "other" };

  test("TTL 内は同じ一覧を使い、期限が切れたら取り直す", async () => {
    let now = 0;
    let calls = 0;
    const loadTags = createTagCache(
      async () => {
        calls += 1;
        return TAGS;
      },
      () => now,
    );

    expect(await loadTags(APP)).toBe(TAGS);
    expect(await loadTags(APP)).toBe(TAGS);
    expect(calls).toBe(1);

    now += 5 * 60 * 1000;
    await loadTags(APP);
    expect(calls).toBe(2);
  });

  test("source ごとにキャッシュする", async () => {
    let calls = 0;
    const loadTags = createTagCache(
      async (source) => {
        calls += 1;
        return source.kind === "monorepo" && source.project === "app" ? TAGS : [];
      },
      () => 0,
    );

    await loadTags(APP);
    await loadTags(OTHER);
    await loadTags(APP);

    expect(calls).toBe(2);
  });

  test("同じ source の取得中は同じリクエストを共有する", async () => {
    let calls = 0;
    let resolveTags!: (tags: readonly ImageTagOption[]) => void;
    const loadTags = createTagCache(
      () => {
        calls += 1;
        return new Promise((resolve) => {
          resolveTags = resolve;
        });
      },
      () => 0,
    );

    const first = loadTags(APP);
    const second = loadTags(APP);
    await Promise.resolve();
    expect(calls).toBe(1);

    resolveTags(TAGS);
    expect(await first).toBe(TAGS);
    expect(await second).toBe(TAGS);

    // 取得完了後の呼び出しは、共有した結果の TTL キャッシュを使う。
    expect(await loadTags(APP)).toBe(TAGS);
    expect(calls).toBe(1);
  });

  test("共有した取得が失敗したら、どちらも空になりログは 1 回だけになる", async () => {
    let calls = 0;
    let logged = 0;
    let rejectTags!: (error: Error) => void;
    const loadTags = createTagCache(
      () => {
        calls += 1;
        return new Promise((_resolve, reject) => {
          rejectTags = reject;
        });
      },
      () => 0,
      () => {
        logged += 1;
      },
    );

    const first = loadTags(APP);
    const second = loadTags(APP);
    await Promise.resolve();
    expect(calls).toBe(1);

    rejectTags(new Error("GitHub is down"));
    expect(await first).toEqual([]);
    expect(await second).toEqual([]);
    expect(logged).toBe(1);
  });

  test("失敗は空の一覧として短くキャッシュし、その間は取り直さない", async () => {
    let now = 0;
    let calls = 0;
    const logged: string[] = [];
    const loadTags = createTagCache(
      async () => {
        calls += 1;
        throw new Error("GitHub is down");
      },
      () => now,
      (message) => logged.push(message),
    );

    expect(await loadTags(APP)).toEqual([]);
    expect(await loadTags(APP)).toEqual([]);
    expect(calls).toBe(1);
    expect(logged).toHaveLength(1);

    now += 60 * 1000;
    expect(await loadTags(APP)).toEqual([]);
    expect(calls).toBe(2);
  });
});

describe("getImageUpdates", () => {
  test("新着のあるコンテナだけを 200 で返す", async () => {
    const containers = [
      container({ id: "newer", image: "ghcr.io/u7chan/monorepo/app:sha-old" }),
      container({ id: "current", image: "ghcr.io/u7chan/monorepo/app:sha-new" }),
      container({ id: "other", image: "nginx:alpine", canDeploy: false }),
    ];

    const response = await updatesRequest(loaderFor(...containers));
    const body = (await response.json()) as { updates: unknown[]; timestamp: string };

    expect(response.status).toBe(200);
    expect(body.updates).toEqual([
      {
        containerId: "newer",
        latestTag: "sha-new",
        createdAt: "2026-11-13T13:06:22Z",
      },
    ]);
    expect(typeof body.timestamp).toBe("string");
  });

  test("タグ取得に失敗しても、200 で新着なしを返す", async () => {
    const response = await updatesRequest(loaderFor(container()), async () => {
      throw new Error("GitHub is down");
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ updates: [] });
  });

  test("コンテナ一覧の取得に失敗したら 500 を返す", async () => {
    const response = await updatesRequest(async () => {
      throw new Error("docker is down");
    });

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: "Failed to fetch image updates" });
  });

  test("モックモードではモックのタグで判定する", async () => {
    const u7agent = container({
      id: "u7agent",
      name: "u7agent",
      image: "ghcr.io/u7chan/monorepo/u7agent:sha-0ff5c111",
      canDeploy: true,
      deployTarget: "u7agent",
    });

    await withMockMode(async () => {
      const response = await updatesRequest(loaderFor(u7agent), async () => {
        throw new Error("GitHub must not be called in mock mode");
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        updates: [
          {
            containerId: "u7agent",
            latestTag: mockImageTags[0]?.tag,
            createdAt: mockImageTags[0]?.createdAt,
          },
        ],
      });
    });
  });
});
