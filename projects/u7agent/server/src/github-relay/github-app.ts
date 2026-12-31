/**
 * GitHub App の認証と、中継が使う GitHub REST API。トークンは保存せず、用途ごとに権限を絞って発行する。
 * 応答の本文やヘッダは、秘密値の写り込みを避けるため、選んだ文言以外をエラーに載せない。
 */
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { z } from "zod";
import { readCappedBody } from "../bounded-body";
import { httpError } from "../errors";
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

export const GITHUB_APP_KEY_ENV = "GITHUB_RELAY_APP_PRIVATE_KEY";
export const GITHUB_APP_KEY_FILE_ENV = "GITHUB_RELAY_APP_PRIVATE_KEY_FILE";

export interface GithubAppCredentials {
  /** App ID か Client ID */
  appId: string;
  privateKey: KeyObject;
}

type Permissions = Partial<Record<"contents" | "pull_requests" | "metadata", "read" | "write">>;

export const PUBLISH_PERMISSIONS = { contents: "write", pull_requests: "write" } as const satisfies Permissions;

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

export interface GithubApp {
  /** App で選ばれている公開リポジトリ */
  listRepositories(signal?: AbortSignal): Promise<GithubRelayRepository[]>;
  /** App で選ばれた公開リポジトリで、確認したときの名前のままかを確かめる */
  requireRepository(repository: { id: number; owner: string; repo: string }, signal?: AbortSignal): Promise<void>;
  /** 1 リポジトリだけに使えるトークン */
  repositoryToken(repositoryId: number, permissions: Permissions): Promise<string>;
  /** ブランチから作られた PR。閉じたものを含む */
  findPullRequests(input: { token: string; repository: RepositoryRef; branch: string }): Promise<PullRequest[]>;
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

const ErrorSchema = z.object({
  message: z.string().catch(""),
  errors: z.array(z.object({ message: z.string().catch("") }).catch({ message: "" })).catch([]),
});

function isExposed(path: string, roots: readonly string[]): boolean {
  const resolve = (value: string): string | undefined => {
    try {
      return realpathSync(value);
    } catch {
      return undefined;
    }
  };
  const target = resolve(path);
  if (target === undefined) return false;
  return roots.some((root) => {
    const base = resolve(root);
    if (base === undefined) return false;
    const inside = relative(base, target);
    return inside !== ".." && !inside.startsWith("../") && !isAbsolute(inside);
  });
}

/** 未設定なら undefined。形の誤りは起動時に分かるよう例外にする */
export function loadGithubAppCredentials(
  env: NodeJS.ProcessEnv,
  /** 未信頼のデータを扱う git が読める場所 */
  exposedRoots: readonly string[] = [],
): GithubAppCredentials | undefined {
  const appId = env.GITHUB_RELAY_APP_ID?.trim();
  const path = env[GITHUB_APP_KEY_FILE_ENV]?.trim();
  let pem = env[GITHUB_APP_KEY_ENV]?.trim();
  if (path && isExposed(path, exposedRoots)) {
    throw new Error(
      `${GITHUB_APP_KEY_FILE_ENV} は、中継の git から読める場所に置けません。/run/secrets などへ移してください`,
    );
  }
  if (!pem && path) {
    try {
      pem = readFileSync(path, "utf8").trim();
    } catch (error) {
      throw new Error(`${GITHUB_APP_KEY_FILE_ENV} のファイルを読めません (${(error as NodeJS.ErrnoException).code})`);
    }
  }
  if (!appId && !pem) return undefined;
  if (!appId || !pem) throw new Error("GITHUB_RELAY_APP_ID と GitHub App の秘密鍵は、両方を設定してください");
  let privateKey: KeyObject | undefined;
  try {
    // 1 行の環境変数で渡せるよう `\n` の表記も受け付ける
    privateKey = createPrivateKey(pem.replaceAll("\\n", "\n"));
  } catch {
    // 元の例外は鍵の断片を含み得るので捨てる
  }
  if (privateKey?.asymmetricKeyType !== "rsa") {
    throw new Error("GitHub App の秘密鍵を読めません。GitHub で発行した PEM をそのまま設定してください");
  }
  return { appId, privateKey };
}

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
  credentials: GithubAppCredentials | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): GithubApp {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;

  const request = async (
    action: string,
    path: string,
    token: string,
    init: { method?: string; json?: unknown; signal?: AbortSignal | undefined } = {},
  ): Promise<unknown> => {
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
    if (!response.ok) throw refusal(action, response, text);
    return parseJson(text);
  };

  const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw httpError(502, "GitHub の応答が不正です");
    return parsed.data;
  };

  const asApp = async (action: string, path: string, init?: Parameters<typeof request>[3]): Promise<unknown> => {
    if (!options.credentials) {
      throw httpError(503, "GitHub App が設定されていません。中継に App ID と秘密鍵を設定してください");
    }
    try {
      return await request(action, path, appToken(options.credentials, now()), init);
    } catch (error) {
      // App ID が実在しないと、一覧の取得は 401 ではなく 404 になる
      const unknownApp = init?.method === undefined ? [401, 404] : [401];
      if (error instanceof GithubRefusal && unknownApp.includes(error.githubStatus)) {
        throw httpError(502, "GitHub App の認証に失敗しました。中継の App ID、秘密鍵、時計を確認してください");
      }
      throw error;
    }
  };

  const installationId = async (signal?: AbortSignal): Promise<number> => {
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
    return installation.id;
  };

  const issueToken = async (body: object, signal?: AbortSignal): Promise<string> => {
    const id = await installationId(signal);
    const issued = await asApp("GitHub の一時トークンの発行", `/app/installations/${id}/access_tokens`, {
      method: "POST",
      json: body,
      signal,
    });
    return parse(z.object({ token: z.string().min(1) }), issued).token;
  };

  const installedRepositories = async (signal?: AbortSignal) => {
    const token = await issueToken({ permissions: { metadata: "read" } satisfies Permissions }, signal);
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

  return {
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

    repositoryToken: (repositoryId, permissions) => issueToken({ repository_ids: [repositoryId], permissions }),

    async findPullRequests({ token, repository, branch }) {
      const { id, owner, repo } = repository;
      const query = new URLSearchParams({ state: "all", head: `${owner}:${branch}`, per_page: String(PAGE_SIZE) });
      const found = await request("PR の確認", `/repos/${owner}/${repo}/pulls?${query}`, token);
      // 条件が効かない応答でも、別の PR を自分のものと取り違えない
      return parse(z.array(PullRequestSchema), found)
        .filter((item) => item.head.ref === branch && item.head.repo?.id === id)
        .map(pullRequest);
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
