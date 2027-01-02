/** BFF から GitHub 中継を呼ぶクライアント。拒否の理由と対処は、文言を変えずに呼び出し側へ返す。 */
import { z } from "zod";
import { readCappedBody } from "../bounded-body";
import { httpError } from "../errors";
import { githubAppFingerprint } from "../github-app-key";
import { startRequestDeadline } from "../request-deadline";
import { SerialLock } from "../serial-lock";
import {
  GithubCandidateCreatedSchema,
  GithubCommentPostSchema,
  GithubIssueContentSchema,
  GithubIssuePostSchema,
  GithubIssueSearchSchema,
  GithubPublicationSchema,
  GithubPullRequestCommentsSchema,
  GithubPullRequestContentSchema,
  GithubRelayAppCheckSchema,
  GithubRelayAppStateSchema,
  GithubRelayRejection,
  GithubRelayRepositorySchema,
  GithubReviewPostSchema,
  type GithubCandidateCreated,
  type GithubCommentPost,
  type GithubCommentPostBody,
  type GithubIssueContent,
  type GithubIssuePost,
  type GithubIssuePostBody,
  type GithubIssueSearch,
  type GithubPublication,
  type GithubPullRequestComments,
  type GithubPullRequestContent,
  type GithubPullRequestText,
  type GithubRelayAppCheck,
  type GithubRelayRepository,
  type GithubReviewPost,
  type GithubReviewPostBody,
} from "./protocol";

/** 検査の待ち行列と base の取得を含む、1 件の期限 */
const CREATE_TIMEOUT_MS = 15 * 60_000;
/** base の取得、push、GitHub API の呼び出しを含む。切れても中継の処理は続くので、`publication` で結果を確かめる */
const PUBLISH_TIMEOUT_MS = 30 * 60_000;
const GITHUB_TIMEOUT_MS = 2 * 60_000;
/** 変更ファイルやコメントの全ページ */
const READ_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** 制御文字の多い本文は、JSON にすると数倍に膨らむ */
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

/** BFF に登録された App。未登録なら null */
export type GithubAppSource = () => { appId: string; privateKey: string } | null;

export interface GithubReadInput {
  owner: string;
  repo: string;
  number: number;
  signal?: AbortSignal | undefined;
}

export interface GithubIssueSearchInput {
  owner: string;
  repo: string;
  query: string;
  state: "open" | "closed" | "all";
  labels: string[];
  signal?: AbortSignal | undefined;
}

export interface GithubRelayClient {
  /** 登録された App を中継へ渡し、使えるかを GitHub で確かめる */
  checkApp(signal?: AbortSignal): Promise<GithubRelayAppCheck>;
  /** 登録された App と中継の App をそろえる。登録を消したときは中継からも消す */
  syncApp(signal?: AbortSignal): Promise<void>;
  createCandidate(input: {
    owner: string;
    repo: string;
    base?: string | undefined;
    /** コミットを追加する、作成済みの PR の番号 */
    pullRequest?: number | undefined;
    bundle: ReadableStream<Uint8Array>;
    signal?: AbortSignal | undefined;
  }): Promise<GithubCandidateCreated>;
  deleteCandidate(id: string): Promise<void>;
  /** GitHub App で選ばれている公開リポジトリ */
  repositories(signal?: AbortSignal): Promise<GithubRelayRepository[]>;
  pullRequest(input: GithubReadInput): Promise<GithubPullRequestContent>;
  pullRequestComments(input: GithubReadInput): Promise<GithubPullRequestComments>;
  issue(input: GithubReadInput): Promise<GithubIssueContent>;
  /** 1 つのリポジトリの中だけを探す。PR は含まない */
  searchIssues(input: GithubIssueSearchInput): Promise<GithubIssueSearch>;
  /** 候補に PR の題名と本文を加えて固定する。作成済みの PR への追加では省く。書き込みはしない */
  preparePublication(input: { candidateId: string } & Partial<GithubPullRequestText>): Promise<GithubPublication>;
  publication(id: string): Promise<GithubPublication>;
  /** ユーザーが承認した後にだけ呼ぶ */
  executePublication(id: string): Promise<GithubPublication>;
  /** PR の作成だけをやり直す。`needs_check` では、ユーザーがブランチを確かめた後にだけ呼ぶ */
  createPullRequest(id: string): Promise<GithubPublication>;
  /** GitHub の状態と照合する。書き込みはしない */
  checkPublication(id: string): Promise<GithubPublication>;
  /** 宛先を確かめ、投稿する内容を固定する。書き込みはしない */
  prepareComments(input: GithubCommentPostBody, signal?: AbortSignal): Promise<GithubCommentPost>;
  commentPost(id: string): Promise<GithubCommentPost>;
  /** 承認を待つ内容を捨てる。始めた投稿は止まらない */
  discardComments(id: string): Promise<void>;
  /** ユーザーが承認した後にだけ呼ぶ */
  postComments(id: string): Promise<GithubCommentPost>;
  /** GitHub の状態と照合する。書き込みはしない */
  checkComments(id: string): Promise<GithubCommentPost>;
  /** 指摘の位置を差分で確かめ、レビューの内容を固定する。以下はコメントの投稿と同じ */
  prepareReview(input: GithubReviewPostBody, signal?: AbortSignal): Promise<GithubReviewPost>;
  reviewPost(id: string): Promise<GithubReviewPost>;
  discardReview(id: string): Promise<void>;
  postReview(id: string): Promise<GithubReviewPost>;
  checkReview(id: string): Promise<GithubReviewPost>;
  /** Issue の起票か更新の内容を固定する。以下はコメントの投稿と同じ */
  prepareIssue(input: GithubIssuePostBody, signal?: AbortSignal): Promise<GithubIssuePost>;
  issuePost(id: string): Promise<GithubIssuePost>;
  discardIssue(id: string): Promise<void>;
  postIssue(id: string): Promise<GithubIssuePost>;
  checkIssue(id: string): Promise<GithubIssuePost>;
}

/** 未設定なら undefined。GitHub 連携を使えない配備として扱う */
export function createGithubRelayClientFromEnv(
  env: NodeJS.ProcessEnv,
  app: GithubAppSource,
  fetchImpl?: typeof fetch,
): GithubRelayClient | undefined {
  const baseUrl = env.PI_GITHUB_RELAY_URL?.trim();
  const token = env.PI_GITHUB_RELAY_TOKEN?.trim();
  return baseUrl && token
    ? createGithubRelayClient({ baseUrl, token, app, ...(fetchImpl ? { fetchImpl } : {}) })
    : undefined;
}

export function createGithubRelayClient(options: {
  baseUrl: string;
  token: string;
  app: GithubAppSource;
  fetchImpl?: typeof fetch;
}): GithubRelayClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;

  const request = async (
    path: string,
    init: RequestInit & { duplex?: "half" },
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<string> => {
    const deadline = startRequestDeadline(timeoutMs, signal);
    try {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        redirect: "error",
        headers: { Authorization: `Bearer ${options.token}` },
        signal: deadline.signal,
      });
      const text = await readCappedBody(response, MAX_RESPONSE_BYTES);
      if (text === undefined) throw httpError(502, "GitHub 中継の応答が大きすぎます");
      if (!response.ok) throw responseError(response.status, text);
      return text;
    } catch (error) {
      if (deadline.timedOut) throw httpError(504, "GitHub 中継の処理が時間内に終わりませんでした");
      if (deadline.aborted || error instanceof GithubRelayRejection || "statusCode" in (error as object)) throw error;
      throw httpError(502, "GitHub 中継に接続できませんでした");
    } finally {
      deadline.clear();
    }
  };

  const parse = <T>(schema: z.ZodType<T>, text: string): T => {
    const parsed = schema.safeParse(parseJson(text));
    if (!parsed.success) throw httpError(502, "GitHub 中継の応答が不正です");
    return parsed.data;
  };

  const publication = async (id: string, action = "", timeoutMs = REQUEST_TIMEOUT_MS): Promise<GithubPublication> => {
    if (action) await syncApp();
    const path = `/v1/publications/${encodeURIComponent(id)}${action}`;
    return parse(GithubPublicationSchema, await request(path, { method: action ? "POST" : "GET" }, timeoutMs));
  };

  /** 承認を求めてから投稿するもの。コメント・レビュー・Issue で同じ口を持つ */
  const postsAt = <T>(root: string, schema: z.ZodType<T>) => {
    const at = async (id: string, action = "", timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> => {
      if (action) await syncApp();
      const path = `${root}/${encodeURIComponent(id)}${action}`;
      return parse(schema, await request(path, { method: action ? "POST" : "GET" }, timeoutMs));
    };
    return {
      async prepare(input: object, signal?: AbortSignal): Promise<T> {
        await syncApp(signal);
        return parse(
          schema,
          await request(root, { method: "POST", body: JSON.stringify(input) }, READ_TIMEOUT_MS, signal),
        );
      },
      read: (id: string) => at(id),
      async discard(id: string): Promise<void> {
        await request(`${root}/${encodeURIComponent(id)}`, { method: "DELETE" }, REQUEST_TIMEOUT_MS);
      },
      execute: (id: string) => at(id, "/execute", PUBLISH_TIMEOUT_MS),
      check: (id: string) => at(id, "/check", READ_TIMEOUT_MS),
    };
  };
  const comments = postsAt("/v1/comment-posts", GithubCommentPostSchema);
  const reviews = postsAt("/v1/review-posts", GithubReviewPostSchema);
  const issues = postsAt("/v1/issue-posts", GithubIssuePostSchema);

  /** 中継は App をメモリにだけ持つので、再起動や登録の変更に毎回追いつかせる */
  const syncLock = new SerialLock();
  // 並行させると、先に読んだ古い登録が後から中継へ書き戻される
  const syncApp = (signal?: AbortSignal): Promise<void> => syncLock.run(() => syncOnce(signal));
  const syncOnce = async (signal?: AbortSignal): Promise<void> => {
    signal?.throwIfAborted();
    const app = options.app();
    const desired = app ? githubAppFingerprint(app.appId, app.privateKey) : null;
    const state = parse(GithubRelayAppStateSchema, await request("/v1/app", {}, REQUEST_TIMEOUT_MS, signal));
    if (state.fingerprint === desired) return;
    const init = app ? { method: "PUT", body: JSON.stringify(app) } : { method: "DELETE" };
    await request("/v1/app", init, REQUEST_TIMEOUT_MS, signal);
  };

  const read = async (path: string, { owner, repo, number, signal }: GithubReadInput): Promise<string> => {
    await syncApp(signal);
    const query = new URLSearchParams({ owner, repo });
    return request(`/v1/${path.replace(":number", String(number))}?${query}`, {}, READ_TIMEOUT_MS, signal);
  };

  return {
    syncApp,
    pullRequest: async (input) => parse(GithubPullRequestContentSchema, await read("pull-requests/:number", input)),
    pullRequestComments: async (input) =>
      parse(GithubPullRequestCommentsSchema, await read("pull-requests/:number/comments", input)),
    issue: async (input) => parse(GithubIssueContentSchema, await read("issues/:number", input)),
    async searchIssues({ owner, repo, query, state, labels, signal }) {
      await syncApp(signal);
      const params = new URLSearchParams({ owner, repo, query, state });
      for (const label of labels) params.append("label", label);
      return parse(GithubIssueSearchSchema, await request(`/v1/issues?${params}`, {}, GITHUB_TIMEOUT_MS, signal));
    },
    async checkApp(signal) {
      await syncApp(signal);
      return parse(GithubRelayAppCheckSchema, await request("/v1/app/check", {}, GITHUB_TIMEOUT_MS, signal));
    },
    async createCandidate({ owner, repo, base, pullRequest, bundle, signal }) {
      await syncApp(signal);
      const query = new URLSearchParams({
        owner,
        repo,
        ...(base === undefined ? {} : { base }),
        ...(pullRequest === undefined ? {} : { pullRequest: String(pullRequest) }),
      });
      const text = await request(
        `/v1/candidates?${query}`,
        { method: "POST", body: bundle, duplex: "half" },
        CREATE_TIMEOUT_MS,
        signal,
      );
      return parse(GithubCandidateCreatedSchema, text);
    },
    async deleteCandidate(id) {
      await request(`/v1/candidates/${encodeURIComponent(id)}`, { method: "DELETE" }, REQUEST_TIMEOUT_MS);
    },
    async repositories(signal) {
      await syncApp(signal);
      const text = await request("/v1/repositories", {}, GITHUB_TIMEOUT_MS, signal);
      return parse(z.object({ repositories: z.array(GithubRelayRepositorySchema) }), text).repositories;
    },
    async preparePublication(input) {
      const init = { method: "POST", body: JSON.stringify(input) };
      return parse(GithubPublicationSchema, await request("/v1/publications", init, REQUEST_TIMEOUT_MS));
    },
    publication: (id) => publication(id),
    executePublication: (id) => publication(id, "/execute", PUBLISH_TIMEOUT_MS),
    createPullRequest: (id) => publication(id, "/pull-request", PUBLISH_TIMEOUT_MS),
    checkPublication: (id) => publication(id, "/check", GITHUB_TIMEOUT_MS),
    prepareComments: comments.prepare,
    commentPost: comments.read,
    discardComments: comments.discard,
    postComments: comments.execute,
    checkComments: comments.check,
    prepareReview: reviews.prepare,
    reviewPost: reviews.read,
    discardReview: reviews.discard,
    postReview: reviews.execute,
    checkReview: reviews.check,
    prepareIssue: issues.prepare,
    issuePost: issues.read,
    discardIssue: issues.discard,
    postIssue: issues.execute,
    checkIssue: issues.check,
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function responseError(status: number, text: string): Error {
  const { error, code } = (parseJson(text) ?? {}) as { error?: unknown; code?: unknown };
  if (status === 401)
    return httpError(502, "GitHub 中継の認証に失敗しました (PI_GITHUB_RELAY_TOKEN を確認してください)");
  const message = typeof error === "string" ? error : `GitHub 中継が失敗しました (HTTP ${status})`;
  return typeof code === "string" ? new GithubRelayRejection(code, message) : httpError(status, message);
}
