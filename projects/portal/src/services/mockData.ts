import { parseImageReference, type ImageSource } from "../lib/image";
import type { Container, ImageTagOption } from "../types/container";

// 各種状態のコンテナデータ
export const mockContainers: Container[] = [
  // running状態 - Webサーバー
  {
    id: "abc123def456789",
    name: "nginx-proxy",
    image: "nginx:alpine",
    state: "running",
    status: "Up 3 days",
    ports: [
      { host: "0.0.0.0", publicPort: 80, privatePort: 80, protocol: "tcp" },
      { host: "0.0.0.0", publicPort: 443, privatePort: 443, protocol: "tcp" },
    ],
    created: "2024-01-15T10:30:00Z",
  },
  // running状態 - インフラでリンクを出さないコンテナ (portal.hidden)
  {
    id: "bcd234efg567890",
    name: "caddy",
    image: "caddy:2",
    state: "running",
    status: "Up 3 days",
    ports: [
      { host: "0.0.0.0", publicPort: 80, privatePort: 80, protocol: "tcp" },
      { host: "0.0.0.0", publicPort: 443, privatePort: 443, protocol: "tcp" },
    ],
    hidden: true,
    created: "2024-01-15T10:30:00Z",
  },
  // running状態 - 単一の HTTPS 入口 (portal.url)。ポート番号は出さない
  {
    id: "cde345fgh678901",
    name: "dozzle",
    image: "ghcr.io/amir20/dozzle:v11.6.6",
    state: "running",
    status: "Up 2 hours",
    ports: [{ host: "0.0.0.0", publicPort: 8888, privatePort: 8080, protocol: "tcp" }],
    url: "https://dozzle.home.arpa",
    deployTarget: "dozzle",
    canDeploy: true,
    created: "2024-01-16T09:00:00Z",
  },
  // running状態 - 外部リリース対応の単一 HTTPS 入口 (LiteLLM)
  {
    id: "cde456fgh789014",
    name: "litellm",
    image: "ghcr.io/berriai/litellm:v1.114.3",
    state: "running",
    status: "Up 4 hours",
    ports: [],
    url: "https://litellm.home.arpa",
    deployTarget: "litellm",
    canDeploy: true,
    created: "2024-01-17T10:00:00Z",
  },
  // running状態 - TLS 終端していない単一の入口 (portal.url が http)
  {
    id: "cdf456ghi789013",
    name: "notes",
    image: "ghcr.io/u7chan/monorepo/notes:sha-0ff5c144",
    state: "running",
    status: "Up 35 minutes",
    ports: [{ host: "0.0.0.0", publicPort: 8004, privatePort: 3000, protocol: "tcp" }],
    url: "http://notes.home.arpa:8004",
    deployTarget: "notes",
    canDeploy: true,
    created: "2024-01-17T09:00:00Z",
  },
  // running状態 - 複数オリジンの HTTPS 入口 (portal.url.<ポート>)
  {
    id: "def456ghi789012",
    name: "agent",
    image: "ghcr.io/u7chan/monorepo/u7agent:sha-0ff5c111",
    state: "running",
    status: "Up 5 hours",
    ports: [
      { host: "0.0.0.0", publicPort: 4317, privatePort: 4317, protocol: "tcp" },
      { host: "0.0.0.0", publicPort: 4318, privatePort: 4318, protocol: "tcp" },
      { host: "0.0.0.0", publicPort: 4319, privatePort: 4319, protocol: "tcp" },
    ],
    urls: {
      4317: "https://agent.home.arpa",
      4318: "https://preview.agent.home.arpa",
      4319: "https://service.agent.home.arpa",
    },
    deployTarget: "u7agent",
    canDeploy: true,
    created: "2024-01-18T11:00:00Z",
  },
  // running状態 - DB
  {
    id: "def789ghi012345",
    name: "postgres-db",
    image: "postgres:15",
    state: "running",
    status: "Up 5 hours",
    ports: [{ host: "0.0.0.0", publicPort: 5432, privatePort: 5432, protocol: "tcp" }],
    created: "2024-01-20T14:00:00Z",
  },
  // exited状態
  {
    id: "ghi012jkl345678",
    name: "redis-cache",
    image: "redis:7",
    state: "exited",
    status: "Exited (0) 2 days ago",
    ports: [],
    created: "2024-01-10T09:00:00Z",
  },
  // paused状態
  {
    id: "jkl345mno678901",
    name: "elasticsearch",
    image: "elasticsearch:8",
    state: "paused",
    status: "Paused",
    ports: [{ host: "0.0.0.0", publicPort: 9200, privatePort: 9200, protocol: "tcp" }],
    created: "2024-01-18T16:30:00Z",
  },
  // 長い名前
  {
    id: "mno678pqr901234",
    name: "my-project-backend-api-server-production",
    image: "mycompany/backend-api:v2.1.3-beta.4",
    state: "running",
    status: "Up 1 week",
    ports: [
      { host: "0.0.0.0", publicPort: 3000, privatePort: 3000, protocol: "tcp" },
      { host: "0.0.0.0", publicPort: 3001, privatePort: 3001, protocol: "tcp" },
    ],
    created: "2024-01-12T08:00:00Z",
  },
  // 長いイメージ名（ghcr のレジストリパス。カード幅に収まるかの確認用）
  {
    id: "pqr123stu456789",
    name: "file-server",
    image:
      "ghcr.io/u7chan/monorepo/file-server@sha256:0f4e2c9b1d7a3586c0be24f9a1d8e37750b6c4a2e91d3f8c7b5a6021de4f9a3c",
    state: "running",
    status: "Up 8 hours",
    ports: [{ host: "0.0.0.0", publicPort: 8010, privatePort: 3000, protocol: "tcp" }],
    created: "2024-01-22T11:00:00Z",
  },
  // 多量ポート
  {
    id: "pqr901stu234567",
    name: "dev-environment",
    image: "ubuntu:22.04",
    state: "running",
    status: "Up 30 minutes",
    ports: [
      { host: "0.0.0.0", publicPort: 8080, privatePort: 80, protocol: "tcp" },
      { host: "0.0.0.0", publicPort: 8081, privatePort: 81, protocol: "tcp" },
      { host: "0.0.0.0", publicPort: 8082, privatePort: 82, protocol: "tcp" },
      { host: "0.0.0.0", publicPort: 8083, privatePort: 83, protocol: "tcp" },
      { host: "0.0.0.0", publicPort: 8084, privatePort: 84, protocol: "tcp" },
    ],
    created: "2024-01-21T10:00:00Z",
  },
  // restarting状態
  {
    id: "stu234vwx567890",
    name: "unstable-app",
    image: "crash-loop:latest",
    state: "restarting",
    status: "Restarting (1) 5 seconds ago",
    ports: [{ host: "0.0.0.0", publicPort: 9000, privatePort: 9000, protocol: "tcp" }],
    created: "2024-01-21T09:00:00Z",
  },
  // ポートなし
  {
    id: "vwx567yza890123",
    name: "background-worker",
    image: "worker:latest",
    state: "running",
    status: "Up 2 days",
    ports: [],
    created: "2024-01-19T12:00:00Z",
  },
];

// portal 自身のモックデータ。一覧（mockContainers）には含めず、セルフ更新の確認にだけ使う。
export const mockPortalContainer: Container = {
  id: "000portal123456",
  name: "portal",
  image: "ghcr.io/u7chan/monorepo/portal:sha-0ff5c111",
  state: "running",
  status: "Up 2 days",
  ports: [{ host: "0.0.0.0", publicPort: 3000, privatePort: 3000, protocol: "tcp" }],
  deployTarget: "portal",
  canDeploy: true,
  created: "2024-01-18T11:00:00Z",
};

// デプロイ UI のモック用タグ。実環境では GitHub Packages から取得する。
// 先頭が最新的で、u7agent は 1 つ前のビルドを稼働中にして New の表示を確認できるようにする。
// 件数は、デプロイ欄が折りたたむ件数より多くして、古いビルドを開く操作も確認できるようにする。
export const mockImageTags: ImageTagOption[] = [
  { tag: "sha-0ff5c144", createdAt: "2026-11-13T13:06:22Z" },
  { tag: "manual-test-abc1234", createdAt: "2026-11-12T09:00:00Z" },
  { tag: "sha-0ff5c111", createdAt: "2026-11-10T09:00:00Z" },
  { tag: "sha-0ff5c0a7", createdAt: "2026-11-08T02:41:10Z" },
  { tag: "sha-0ff5c093", createdAt: "2026-11-05T14:20:33Z" },
  { tag: "sha-0ff5c081", createdAt: "2026-10-30T07:05:48Z" },
  { tag: "sha-0ff5c06e", createdAt: "2026-10-21T11:52:04Z" },
  { tag: "sha-0ff5c052", createdAt: "2026-10-09T23:16:57Z" },
];

const mockDozzleReleaseTags: ImageTagOption[] = [
  { tag: "v11.6.7", createdAt: "2026-12-25T18:18:14Z" },
  { tag: "v11.6.6", createdAt: "2026-12-23T16:22:10Z" },
  { tag: "v11.6.5", createdAt: "2026-12-22T19:35:43Z" },
];

export const mockReleaseImageTags: ImageTagOption[] = [
  { tag: "v1.115.1", createdAt: "2026-12-25T02:10:08Z" },
  { tag: "v1.115.0", createdAt: "2026-12-22T21:49:52Z" },
  { tag: "v1.114.3", createdAt: "2026-12-25T01:55:02Z" },
  { tag: "v1.114.2", createdAt: "2026-12-19T02:37:14Z" },
  { tag: "v1.114.1", createdAt: "2026-12-18T05:02:38Z" },
  { tag: "v1.108.35", createdAt: "2026-12-23T23:07:24Z" },
];

export function mockImageTagsForSource(source: ImageSource): ImageTagOption[] {
  if (source.kind === "monorepo") {
    return mockImageTags;
  }
  return source.repository === "amir20/dozzle" ? mockDozzleReleaseTags : mockReleaseImageTags;
}

// モックのデプロイが反映されるまでの時間。経過の表示を確認できる長さにする
export const MOCK_DEPLOY_MS = 8000;

export interface MockDeploy {
  name: string;
  tag: string;
  startedAt: number;
}

const mockDeploys = new Map<string, MockDeploy>();

export function recordMockDeploy(name: string, tag: string, startedAt = Date.now()): void {
  mockDeploys.set(name, { name, tag, startedAt });
}

/**
 * 起動から一定時間が過ぎたデプロイを、作り直されたコンテナ (別の ID・新しいタグ) として返す。
 */
export function applyMockDeploys(
  containers: readonly Container[],
  now = Date.now(),
  deploys: ReadonlyMap<string, MockDeploy> = mockDeploys,
): Container[] {
  return containers.map((container) => {
    const deploy = deploys.get(container.name);
    if (!deploy || now - deploy.startedAt < MOCK_DEPLOY_MS) {
      return container;
    }

    return {
      ...container,
      id: deploy.startedAt.toString(16).padStart(15, "0"),
      image: `${parseImageReference(container.image).repository}:${deploy.tag}`,
      state: "running",
      status: "Up a few seconds",
    };
  });
}

// 大量データ生成（レイアウトテスト用）
export function generateManyContainers(count: number): Container[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `container${String(i).padStart(12, "0")}`,
    name: `service-${i % 5 === 0 ? "very-long-service-name-for-layout-test" : `app-${i}`}`,
    image: `image${i}:latest`,
    state: i % 3 === 0 ? "running" : i % 3 === 1 ? "exited" : "paused",
    status: i % 3 === 0 ? "Up 1 hour" : i % 3 === 1 ? "Exited (0)" : "Paused",
    ports:
      i % 2 === 0
        ? [{ host: "0.0.0.0", publicPort: 8000 + i, privatePort: 80, protocol: "tcp" }]
        : [],
    created: new Date(Date.now() - i * 3600000).toISOString(),
  }));
}

// 環境変数チェック用関数
export function isMockMode(): boolean {
  return process.env.USE_MOCK_DATA === "true";
}
