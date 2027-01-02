/**
 * GitHub App の認証と、中継が使う GitHub REST API。トークンは保存せず、用途ごとに権限を絞って発行する。
 * 応答の本文やヘッダは、秘密値の写り込みを避けるため、選んだ文言以外をエラーに載せない。
 */
import { sign } from "node:crypto";
import { z } from "zod";
import { readCappedBody } from "../bounded-body";
import { httpError } from "../errors";
import type { GithubAppCredentials } from "../github-app-key";
import { startRequestDeadline } from "../request-deadline";
import { isGithubName } from "../skill-source";
import type { GithubRelayRepository } from "./protocol";

const API_ORIGIN = "https://api.github.com";
const API_VERSION = "2026-03-10";
const API_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const PAGE_SIZE = 100;
const MAX_PAGES = 100;
/** GitHub の上限は 10 分。時計のずれを見込んで短くする */
const JWT_LIFETIME_SECONDS = 9 * 60;
const JWT_BACKDATE_SECONDS = 60;

type Permissions = Partial<Record<"contents" | "pull_requests" | "issues" | "metadata", "read" | "write">>;

/** 無くても、Issue 以外の機能は使えるようにする */
const ISSUES_MISSING = "GitHub App に Issues の権限がないため、Issue を操作できません。";

export const PUBLISH_PERMISSIONS = { contents: "write", pull_requests: "write" } as const satisfies Permissions;

/** コミットを追加してよいかの判定に使う、PR の今の状態 */
export interface PullRequestDetail extends PullRequest {
  title: string;
  open: boolean;
  branch: string;
  /** fork が消えていれば null */
  headRepositoryId: number | null;
  /** App が作った PR か */
  ownedByApp: boolean;
  /** PR を受けるリポジトリの、今の既定ブランチ */
  defaultBranch: string;
}

export interface PullRequest {
  number: number;
  url: string;
  headOid: string;
  base: string;
}

/** GitHub が要求を断った。書き込みは行われていない */
export class GithubRefusal extends Error {
  constructor(
    readonly statusCode: number,
    /** GitHub の応答の HTTP ステータス */
    readonly githubStatus: number,
    message: string,
  ) {
    super(message);
    this.name = "GithubRefusal";
  }
}

interface RequestOptions {
  method?: string;
  json?: unknown;
  signal?: AbortSignal | undefined;
  /** 404 のときに返す文言 */
  notFound?: string;
}

export interface GithubApp {
  /** REST の呼び出し。中継の中で、用途を固定した読み取りを組み立てるために使う */
  request(action: string, path: string, token: string, init?: RequestOptions): Promise<unknown>;
  /** GraphQL の `data`。一部でも失敗していればエラーにする */
  graphql(
    action: string,
    query: string,
    variables: Record<string, unknown>,
    token: string,
    signal?: AbortSignal,
  ): Promise<unknown>;
  /** App の URL 用の名前。インストールされていなくても取れる */
  slug(signal?: AbortSignal): Promise<string>;
  /** Issue を読み書きする権限が、インストール先で許可されているか */
  canUseIssues(signal?: AbortSignal): Promise<boolean>;
  /** App で選ばれている公開リポジトリ */
  listRepositories(signal?: AbortSignal): Promise<GithubRelayRepository[]>;
  /** App で選ばれた公開リポジトリで、確認したときの名前のままかを確かめる */
  requireRepository(repository: { id: number; owner: string; repo: string }, signal?: AbortSignal): Promise<void>;
  /** 1 リポジトリだけに使えるトークン */
  repositoryToken(repositoryId: number, permissions: Permissions, signal?: AbortSignal): Promise<string>;
  /** ブランチから作られた PR。閉じたものを含む */
  findPullRequests(input: { token: string; repository: RepositoryRef; branch: string }): Promise<PullRequest[]>;
  getPullRequest(input: {
    token: string;
    repository: RepositoryRef;
    number: number;
    signal?: AbortSignal | undefined;
  }): Promise<PullRequestDetail>;
  createPullRequest(input: {
    token: string;
    repository: RepositoryRef;
    branch: string;
    base: string;
    title: string;
    body: string;
  }): Promise<PullRequest>;
}

type RepositoryRef = { id: number; owner: string; repo: string };

const GithubAppSlugSchema = z.object({ slug: z.string().regex(/^[A-Za-z0-9-]+$/) });

const InstallationSchema = z.object({
  id: z.number().int().positive(),
  suspended_at: z.string().nullish(),
  permissions: z.record(z.string(), z.string()),
});

const RepositoryPageSchema = z.object({
  repositories: z.array(
    z.object({
      id: z.number().int().positive(),
      name: z.string().refine(isGithubName),
      owner: z.object({ login: z.string().refine(isGithubName) }),
      default_branch: z.string().min(1),
      private: z.boolean(),
    }),
  ),
});

const PullRequestSchema = z.object({
  number: z.number().int().positive(),
  html_url: z.string().startsWith("https://github.com/"),
  head: z.object({ ref: z.string(), sha: z.string(), repo: z.object({ id: z.number() }).nullable() }),
  base: z.object({ ref: z.string() }),
});

const PullRequestDetailSchema = PullRequestSchema.extend({
  title: z.string(),
  state: z.string(),
  user: z.object({ login: z.string(), type: z.string() }).nullable(),
  base: z.object({ ref: z.string(), repo: z.object({ default_branch: z.string().min(1) }) }),
});

const GraphqlSchema = z.object({
  data: z.unknown(),
  errors: z
    .array(
      z.object({
        type: z
          .string()
          .regex(/^[A-Z_]+$/)
          .catch("UNKNOWN"),
      }),
    )
    .default([]),
});

const ErrorSchema = z.object({
  message: z.string().catch(""),
  errors: z.array(z.object({ message: z.string().catch("") }).catch({ message: "" })).catch([]),
});

function appToken({ appId, privateKey }: GithubAppCredentials, nowMs: number): string {
  const seconds = Math.floor(nowMs / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { iat: seconds - JWT_BACKDATE_SECONDS, exp: seconds + JWT_LIFETIME_SECONDS, iss: appId };
  const payload = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}`;
  return `${payload}.${sign("sha256", Buffer.from(payload), privateKey).toString("base64url")}`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function refusal(action: string, response: Response, text: string): Error {
  const { status, headers } = response;
  if (status >= 500) return httpError(502, `${action}に失敗しました（GitHub の HTTP ${status}）`);
  const parsed = ErrorSchema.safeParse(parseJson(text));
  const details = parsed.success ? [parsed.data.message, ...parsed.data.errors.map((item) => item.message)] : [];
  const limited = status === 429 || headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after");
  if (limited || details.some((detail) => /rate limit/i.test(detail))) {
    return new GithubRefusal(429, status, "GitHub の利用制限に達しました。時間をおいて試してください");
  }
  const reason = details
    .filter((detail) => detail !== "")
    .join(" / ")
    .replaceAll(/\p{Cc}+/gu, " ")
    .slice(0, 300);
  return new GithubRefusal(
    502,
    status,
    `${action}を GitHub が断りました（HTTP ${status}${reason ? `: ${reason}` : ""}）`,
  );
}

export function createGithubApp(options: {
  /** 未登録なら undefined。登録の変更は次の要求から効く */
  credentials: () => GithubAppCredentials | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): GithubApp {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;

  const request = async (action: string, path: string, token: string, init: RequestOptions = {}): Promise<unknown> => {
    const deadline = startRequestDeadline(API_TIMEOUT_MS, init.signal);
    let response: Response;
    let text: string | undefined;
    try {
      response = await fetchImpl(`${API_ORIGIN}${path}`, {
        method: init.method ?? "GET",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "User-Agent": "u7agent",
          "X-GitHub-Api-Version": API_VERSION,
          ...(init.json === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
        redirect: "manual",
        credentials: "omit",
        signal: deadline.signal,
      });
      text = await readCappedBody(response, MAX_RESPONSE_BYTES);
    } catch {
      if (deadline.aborted) throw httpError(499, "中断されました");
      throw deadline.timedOut
        ? httpError(504, `${action}が時間内に終わりませんでした`)
        : httpError(502, `${action}のために GitHub へ接続できませんでした`);
    } finally {
      deadline.clear();
    }
    if (text === undefined) throw httpError(502, `${action}の応答が大きすぎます`);
    if (response.status === 404 && init.notFound !== undefined) throw httpError(404, init.notFound);
    if (!response.ok) throw refusal(action, response, text);
    return parseJson(text);
  };

  const graphql: GithubApp["graphql"] = async (action, query, variables, token, signal) => {
    const json = { query, variables };
    const parsed = GraphqlSchema.safeParse(await request(action, "/graphql", token, { method: "POST", json, signal }));
    if (!parsed.success) throw httpError(502, "GitHub の応答が不正です");
    const { data, errors } = parsed.data;
    if (errors.length === 0) return data;
    // GraphQL は、権限不足や利用制限も HTTP 200 で返す
    if (errors.some(({ type }) => type === "RATE_LIMITED")) {
      throw httpError(429, "GitHub の利用制限に達しました。時間をおいて試してください");
    }
    const types = [...new Set(errors.map(({ type }) => type))].join(", ");
    throw httpError(502, `${action}を GitHub が断りました（GraphQL: ${types}）`);
  };

  const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw httpError(502, "GitHub の応答が不正です");
    return parsed.data;
  };

  const asApp = async (action: string, path: string, init?: Parameters<typeof request>[3]): Promise<unknown> => {
    const credentials = options.credentials();
    if (!credentials) throw httpError(503, "GitHub App が登録されていません。設定 → GitHub で登録してください");
    try {
      return await request(action, path, appToken(credentials, now()), init);
    } catch (error) {
      // App ID が実在しないと、一覧の取得は 401 ではなく 404 になる
      const unknownApp = init?.method === undefined ? [401, 404] : [401];
      if (error instanceof GithubRefusal && unknownApp.includes(error.githubStatus)) {
        throw httpError(
          502,
          "GitHub App の認証に失敗しました。App ID と秘密鍵の組み合わせと、中継の時計を確認してください",
        );
      }
      throw error;
    }
  };

  const requireInstallation = async (signal?: AbortSignal): Promise<z.infer<typeof InstallationSchema>> => {
    const installations = parse(
      z.array(InstallationSchema),
      await asApp("GitHub App の確認", "/app/installations?per_page=2", { signal }),
    );
    const [installation] = installations;
    if (!installation) {
      throw httpError(409, "GitHub App がインストールされていません。GitHub の画面でリポジトリを選んでください");
    }
    if (installations.length > 1) {
      throw httpError(409, "GitHub App のインストール先が複数あります。自分のアカウントだけに入れてください");
    }
    if (installation.suspended_at) throw httpError(409, "GitHub App のインストールが停止されています");
    const missing = Object.entries(PUBLISH_PERMISSIONS).some(
      ([name, access]) => installation.permissions[name] !== access,
    );
    if (missing) {
      throw httpError(409, "GitHub App の権限が足りません。Contents と Pull requests の書き込みを許可してください");
    }
    return installation;
  };

  const issueToken = async (
    body: { permissions: Permissions; repository_ids?: number[] },
    signal?: AbortSignal,
  ): Promise<string> => {
    const { id, permissions } = await requireInstallation(signal);
    if (body.permissions.issues && permissions.issues !== "write") {
      throw httpError(
        409,
        `${ISSUES_MISSING}https://github.com/settings/apps/${await slug(signal)}/permissions の Repository permissions で ` +
          "Issues を Read and write にして保存し、GitHub から届く権限の変更をインストール先で承認してください",
      );
    }
    const issued = await asApp("GitHub の一時トークンの発行", `/app/installations/${id}/access_tokens`, {
      method: "POST",
      json: body,
      signal,
    });
    return parse(z.object({ token: z.string().min(1) }), issued).token;
  };

  const installedRepositories = async (signal?: AbortSignal) => {
    const token = await issueToken({ permissions: { metadata: "read" } }, signal);
    const repositories = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const path = `/installation/repositories?per_page=${PAGE_SIZE}&page=${page}`;
      const batch = parse(
        RepositoryPageSchema,
        await request("リポジトリの一覧の取得", path, token, { signal }),
      ).repositories;
      repositories.push(...batch);
      if (batch.length < PAGE_SIZE) return repositories;
    }
    throw httpError(502, "GitHub App で選ばれているリポジトリが多すぎます");
  };

  const pullRequest = (raw: z.infer<typeof PullRequestSchema>): PullRequest => ({
    number: raw.number,
    url: raw.html_url,
    headOid: raw.head.sha,
    base: raw.base.ref,
  });

  const slug = async (signal?: AbortSignal): Promise<string> =>
    parse(GithubAppSlugSchema, await asApp("GitHub App の確認", "/app", { signal })).slug;

  return {
    request,
    graphql,
    slug,

    canUseIssues: async (signal) => (await requireInstallation(signal)).permissions.issues === "write",

    async listRepositories(signal) {
      return (await installedRepositories(signal))
        .filter((item) => !item.private)
        .map((item) => ({
          id: item.id,
          owner: item.owner.login,
          repo: item.name,
          defaultBranch: item.default_branch,
        }));
    },

    async requireRepository({ id, owner, repo }, signal) {
      const found = (await installedRepositories(signal)).find((item) => item.id === id);
      if (!found) {
        throw httpError(
          403,
          `${owner}/${repo} は GitHub App で選ばれていません。GitHub の App の設定で追加してください`,
        );
      }
      if (found.private) throw httpError(403, `${owner}/${repo} は非公開のため使えません`);
      if (found.owner.login !== owner || found.name !== repo) {
        throw httpError(409, "リポジトリが移動または改名されています。現在の URL を origin に設定してください");
      }
    },

    repositoryToken: (repositoryId, permissions, signal) =>
      issueToken({ repository_ids: [repositoryId], permissions }, signal),

    async findPullRequests({ token, repository, branch }) {
      const { id, owner, repo } = repository;
      const query = new URLSearchParams({ state: "all", head: `${owner}:${branch}`, per_page: String(PAGE_SIZE) });
      const found = await request("PR の確認", `/repos/${owner}/${repo}/pulls?${query}`, token);
      // 条件が効かない応答でも、別の PR を自分のものと取り違えない
      return parse(z.array(PullRequestSchema), found)
        .filter((item) => item.head.ref === branch && item.head.repo?.id === id)
        .map(pullRequest);
    },

    async getPullRequest({ token, repository, number, signal }) {
      const path = `/repos/${repository.owner}/${repository.repo}/pulls/${number}`;
      const notFound = `PR #${number} が ${repository.owner}/${repository.repo} にありません`;
      const found = await request("PR の確認", path, token, { signal, notFound });
      const raw = parse(PullRequestDetailSchema, found);
      const bot = `${await slug(signal)}[bot]`.toLowerCase();
      return {
        ...pullRequest(raw),
        title: raw.title,
        open: raw.state === "open",
        branch: raw.head.ref,
        headRepositoryId: raw.head.repo?.id ?? null,
        ownedByApp: raw.user?.type === "Bot" && raw.user.login.toLowerCase() === bot,
        defaultBranch: raw.base.repo.default_branch,
      };
    },

    async createPullRequest({ token, repository, branch, base, title, body }) {
      const created = await request("PR の作成", `/repos/${repository.owner}/${repository.repo}/pulls`, token, {
        method: "POST",
        json: { title, body, head: branch, base },
      });
      return pullRequest(parse(PullRequestSchema, created));
    },
  };
}
