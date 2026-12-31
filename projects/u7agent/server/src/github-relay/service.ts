/**
 * GitHub 中継の HTTP。用途を固定した口だけを置き、GitHub API や git の通信をそのまま通す口は作らない。
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { messageFor } from "../errors";
import type { GithubCandidateStore } from "./candidates";
import { GITHUB_RELAY_TOKEN_MIN_LENGTH, GithubRelayRejection } from "./protocol";

function errorResponse(c: Context, error: unknown): Response {
  if (error instanceof GithubRelayRejection) return c.json({ error: error.message, code: error.code }, 422);
  const status = (error as { statusCode?: unknown }).statusCode;
  if (typeof status === "number") return c.json({ error: messageFor(error) }, status as ContentfulStatusCode);
  console.error(`[u7agent-github-relay] ${messageFor(error)}`);
  return c.json({ error: "中継の処理に失敗しました" }, 500);
}

export function createGithubRelayService(options: { token: string; store: GithubCandidateStore }): Hono {
  const { token, store } = options;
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
    try {
      const created = await store.create({
        owner: c.req.query("owner") ?? "",
        repo: c.req.query("repo") ?? "",
        base: c.req.query("base"),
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

  app.notFound((c) => c.json({ error: "Not found" }, 404));
  app.onError((error, c) => errorResponse(c, error));
  return app;
}
