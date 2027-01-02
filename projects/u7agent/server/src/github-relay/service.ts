/**
 * GitHub 中継の HTTP。用途を固定した口だけを置き、GitHub API や git の通信をそのまま通す口は作らない。
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { readBodyText } from "../bounded-body";
import { httpError } from "../errors";
import { githubAppFingerprint, parseGithubAppKey, type GithubAppCredentials } from "../github-app-key";
import { isGithubName } from "../skill-source";
import type { GithubCandidateStore } from "./candidates";
import type { GithubComments } from "./comments";
import type { GithubApp } from "./github-app";
import type { GithubIssues } from "./issues";
import {
  GITHUB_ISSUE_SEARCH_LIMITS,
  GITHUB_RELAY_TOKEN_MIN_LENGTH,
  GithubRelayAppBodySchema,
  GithubRelayRejection,
  type GithubRelayAppCheck,
} from "./protocol";
import type { GithubReviews } from "./reviews";
import type { GithubReader, GithubReadTarget } from "./reader";
import { publicMessage, type GithubPublications } from "./publications";

export interface GithubAppCredentialStore {
  current: GithubAppCredentials | undefined;
  fingerprint: string | null;
}

const PULL_REQUEST_NUMBER = /^[1-9]\d{0,8}$/;

/** PR の本文の上限が、JSON のエスケープで膨らんでも収まる大きさ */
const MAX_JSON_BYTES = 1024 * 1024;

function parseObject(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function errorResponse(c: Context, error: unknown): Response {
  if (error instanceof GithubRelayRejection) return c.json({ error: error.message, code: error.code }, 422);
  const status = (error as { statusCode?: unknown }).statusCode;
  return c.json({ error: publicMessage(error) }, (typeof status === "number" ? status : 500) as ContentfulStatusCode);
}

export function createGithubRelayService(options: {
  token: string;
  store: GithubCandidateStore;
  app: Pick<GithubApp, "canUseIssues" | "listRepositories" | "slug">;
  credentials: GithubAppCredentialStore;
  publications: GithubPublications;
  reader: GithubReader;
  comments: GithubComments;
  reviews: GithubReviews;
  issues: GithubIssues;
}): Hono {
  const { token, store, publications, credentials, reader } = options;
  if (token.trim().length < GITHUB_RELAY_TOKEN_MIN_LENGTH) {
    throw new Error(`PI_GITHUB_RELAY_TOKEN must be ${GITHUB_RELAY_TOKEN_MIN_LENGTH}+ chars`);
  }
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const expected = digest(`Bearer ${token}`);

  const app = new Hono();
  app.get("/healthz", (c) => c.json({ ok: true }));

  app.use("/v1/*", async (c, next) => {
    if (!timingSafeEqual(digest(c.req.header("authorization") ?? ""), expected)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    await next();
  });

  app.post("/v1/candidates", async (c) => {
    const pullRequest = c.req.query("pullRequest");
    if (pullRequest !== undefined && !PULL_REQUEST_NUMBER.test(pullRequest)) {
      return c.json({ error: "PR の番号の指定が不正です" }, 400);
    }
    try {
      const created = await store.create({
        owner: c.req.query("owner") ?? "",
        repo: c.req.query("repo") ?? "",
        base: c.req.query("base"),
        pullRequest: pullRequest === undefined ? undefined : Number(pullRequest),
        bundle: c.req.raw.body,
        signal: c.req.raw.signal,
      });
      return c.json(created, 201);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/v1/candidates/:id", async (c) => {
    const candidate = await store.get(c.req.param("id"));
    return candidate ? c.json(candidate) : c.json({ error: "候補がないか、期限が切れています" }, 404);
  });

  app.delete("/v1/candidates/:id", async (c) => {
    await store.remove(c.req.param("id"));
    return c.body(null, 204);
  });

  app.get("/v1/app", (c) => c.json({ fingerprint: credentials.fingerprint }));

  app.put("/v1/app", async (c) => {
    const text = await readBodyText(c.req.raw.body?.getReader(), MAX_JSON_BYTES);
    const parsed = GithubRelayAppBodySchema.safeParse(parseObject(text ?? ""));
    const privateKey = parsed.success ? parseGithubAppKey(parsed.data.privateKey) : undefined;
    if (!parsed.success || !privateKey) return c.json({ error: "GitHub App の登録内容が不正です" }, 400);
    const { appId, privateKey: pem } = parsed.data;
    credentials.current = { appId, privateKey };
    credentials.fingerprint = githubAppFingerprint(appId, pem);
    // 起動時には App が無く照合できないため、受け取ったときに行う
    void publications.recover();
    void options.comments.recover();
    void options.reviews.recover();
    void options.issues.recover();
    return c.json({ fingerprint: credentials.fingerprint });
  });

  app.delete("/v1/app", (c) => {
    credentials.current = undefined;
    credentials.fingerprint = null;
    return c.body(null, 204);
  });

  app.get("/v1/app/check", async (c) => {
    const { signal } = c.req.raw;
    const slug = await options.app.slug(signal);
    const result: GithubRelayAppCheck = await options.app.listRepositories(signal).then(
      async (repositories) => ({
        slug,
        repositories,
        problem: null,
        issues: await options.app.canUseIssues(signal),
      }),
      (error: unknown) => ({ slug, repositories: [], problem: publicMessage(error), issues: false }),
    );
    return c.json(result);
  });

  app.get("/v1/repositories", async (c) =>
    c.json({ repositories: await options.app.listRepositories(c.req.raw.signal) }),
  );

  const readTarget = (c: Context): GithubReadTarget => {
    const { owner = "", repo = "" } = c.req.query();
    const number = c.req.param("number") ?? "";
    if (!isGithubName(owner) || !isGithubName(repo) || !PULL_REQUEST_NUMBER.test(number)) {
      throw httpError(400, "リポジトリか番号の指定が不正です");
    }
    return { owner, repo, number: Number(number), signal: c.req.raw.signal };
  };
  app.get("/v1/pull-requests/:number", async (c) => c.json(await reader.pullRequest(readTarget(c))));
  app.get("/v1/pull-requests/:number/comments", async (c) => c.json(await reader.comments(readTarget(c))));

  app.get("/v1/issues/:number", async (c) => c.json(await reader.issue(readTarget(c))));
  app.get("/v1/issues", async (c) => {
    const { owner = "", repo = "", query = "", state = "open" } = c.req.query();
    const labels = c.req.queries("label") ?? [];
    const limits = GITHUB_ISSUE_SEARCH_LIMITS;
    if (!isGithubName(owner) || !isGithubName(repo) || (state !== "open" && state !== "closed" && state !== "all")) {
      throw httpError(400, "リポジトリか状態の指定が不正です");
    }
    if (
      query.length > limits.queryLength ||
      labels.length > limits.labels ||
      labels.some((label) => label.length > 50)
    ) {
      throw httpError(400, `検索する語は ${limits.queryLength} 文字、ラベルは ${limits.labels} 件までです`);
    }
    return c.json(await reader.searchIssues({ owner, repo, query, state, labels, signal: c.req.raw.signal }));
  });

  app.post("/v1/publications", async (c) => {
    const text = await readBodyText(c.req.raw.body?.getReader(), MAX_JSON_BYTES);
    if (text === undefined) return c.json({ error: "要求が大きすぎます" }, 413);
    const { candidateId, title, body } = parseObject(text);
    if (typeof candidateId !== "string") return c.json({ error: "候補の指定が不正です" }, 400);
    return c.json(await publications.prepare(candidateId, { title, body }), 201);
  });
  // 書き込みを途中で止めないよう、以下の処理は要求の中断を伝えない
  app.get("/v1/publications/:id", async (c) => c.json(await publications.get(c.req.param("id"))));
  app.post("/v1/publications/:id/execute", async (c) => c.json(await publications.execute(c.req.param("id"))));
  app.post("/v1/publications/:id/pull-request", async (c) =>
    c.json(await publications.createPullRequest(c.req.param("id"))),
  );
  app.post("/v1/publications/:id/check", async (c) => c.json(await publications.check(c.req.param("id"))));

  for (const [root, posts] of [
    ["/v1/comment-posts", options.comments],
    ["/v1/review-posts", options.reviews],
    ["/v1/issue-posts", options.issues],
  ] as const) {
    app.post(root, async (c) => {
      const text = await readBodyText(c.req.raw.body?.getReader(), MAX_JSON_BYTES);
      if (text === undefined) return c.json({ error: "要求が大きすぎます" }, 413);
      return c.json(await posts.prepare(parseObject(text), c.req.raw.signal), 201);
    });
    app.get(`${root}/:id`, (c) => c.json(posts.get(c.req.param("id") ?? "")));
    app.delete(`${root}/:id`, (c) => {
      posts.discard(c.req.param("id") ?? "");
      return c.body(null, 204);
    });
    app.post(`${root}/:id/execute`, async (c) => c.json(await posts.execute(c.req.param("id") ?? "")));
    app.post(`${root}/:id/check`, async (c) => c.json(await posts.check(c.req.param("id") ?? "")));
  }

  app.notFound((c) => c.json({ error: "Not found" }, 404));
  app.onError((error, c) => errorResponse(c, error));
  return app;
}
