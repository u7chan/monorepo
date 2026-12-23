import { bodyLimit } from "hono/body-limit";
import { getConnInfo } from "@hono/bun";
import { Hono } from "hono";
import type { Context } from "hono";
import { isFetchIntervalMinutes, isFetchIntervalProvider, type FetchIntervalProvider } from "../shared/fetch-interval";
import type { AuthService } from "./auth";
import type { ClaudeRefreshMode, ClaudeRefreshResult, ClaudeResetCreditsResult } from "./claude/service";
import type { ClaudeStartService } from "./claude/start";
import type { CodexApi } from "./codex/api";
import { CodexLoginError } from "./codex/login";
import type { GeminiLogoutResult, GeminiRefreshMode, GeminiRefreshResult } from "./gemini/service";
import type { HealthReport } from "./health";
import type { OpenCodeApi, OpenCodeApiError } from "./opencode/api";
import type { ProbeApi, ProbeConfigError } from "./probe/api";
import type { ProbeErrorCode } from "./probe/service";
import { createRateLimiter, type RateLimiter } from "./rate-limit";
import type { CookieSecureMode } from "./config";
import { clearSessionCookie, sessionCookie } from "./session";
import type { UsagePayload } from "./usage";

/** login / setup の body は 1 KiB まで。6 桁 PIN の JSON には十分で、これ以上は壊れた入力として扱う。 */
const MAX_BODY_BYTES = 1024;

/** 貼り付け URL は長い（コードや state を含む）が、4 KiB を超えるものは壊れた入力とみなす。 */
const MAX_LOGIN_BODY_BYTES = 4096;

/**
 * API は JSON しか返さないので、読み込みも実行もさせない。文書の CSP は index.html の meta で指定する
 * （Bun の HTML ルートはハンドラを通らず、応答ヘッダーを足せないため）。
 */
const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
} as const;

export type AppDeps = {
  health: () => HealthReport;
  auth: AuthService;
  usage: () => UsagePayload;
  codex: CodexApi;
  opencode: OpenCodeApi;
  /** Claude の導入。自動と手動の区別だけを受け取り、起動の可否は service が決める。 */
  claude: {
    refresh: (mode: ClaudeRefreshMode) => Promise<ClaudeRefreshResult>;
    resetCredits: () => Promise<ClaudeResetCreditsResult>;
    logout: () => Promise<boolean>;
  };
  /** Claude の 5 時間窓の開始予約（docs/adr/claude-integration.md）。timer の起動と停止は server.ts が持つ。 */
  claudeStart: Pick<ClaudeStartService, "state" | "saveSettings" | "setEnabled" | "runNow">;
  /** Gemini の導入（docs/adr/gemini-integration.md）。Claude と同じく、起動の可否は service が決める。 */
  gemini: {
    refresh: (mode: GeminiRefreshMode) => Promise<GeminiRefreshResult>;
    logout: () => Promise<GeminiLogoutResult>;
  };
  probe: ProbeApi;
  fetchIntervals: {
    read: () => Record<FetchIntervalProvider, number>;
    write: (provider: FetchIntervalProvider, minutes: number) => Record<FetchIntervalProvider, number>;
  };
  rateLimiter?: RateLimiter;
  clientKey?: (c: Context) => string;
  now?: () => number;
  /** 前段の TLS 終端を信頼し、X-Forwarded-* を読むか。既定は読まない。 */
  trustProxy?: boolean;
  /** auto は要求が HTTPS のとき、always は常に cookie へ Secure を付ける。 */
  cookieSecure?: CookieSecureMode;
};

type AppEnv = { Variables: { clientKey: string } };

export function createApp(deps: AppDeps) {
  const now = deps.now ?? Date.now;
  const rateLimiter = deps.rateLimiter ?? createRateLimiter({ maxFailures: 5, windowMs: 15 * 60 * 1000, now });
  const trustProxy = deps.trustProxy ?? false;
  const cookieSecure = deps.cookieSecure ?? "auto";
  const clientKey = deps.clientKey ?? ((c: Context) => defaultClientKey(c, trustProxy));
  const secureCookie = (c: Context) => cookieSecure === "always" || requestIsSecure(c, trustProxy);
  const tooLarge = (c: Context) => c.json({ error: "invalid_request" as const }, 413);
  const app = new Hono<AppEnv>();

  // 認証が必要な API。auth の設定が壊れているときはデータを返さず 503 にする。
  const requireSession = async (c: Context, next: () => Promise<void>) => {
    const status = deps.auth.status();

    if (status === "misconfigured") {
      return c.json({ error: "misconfigured" as const }, 503);
    }

    if (!deps.auth.readSession(c.req.header("cookie") ?? null)) {
      return c.json({ error: "unauthorized" as const }, 401);
    }

    await next();
  };

  app.use("*", async (c, next) => {
    await next();

    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      c.header(name, value);
    }
  });

  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "no-store");

    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      // bodyLimit は Request を作り直すため、接続元は書き換え前の Request で確定させる。
      c.set("clientKey", clientKey(c));

      // 状態を変える入口は同一 origin からの要求だけ受け付ける。Origin が無い要求 (curl など) も拒否する。
      if (!isSameOrigin(c, trustProxy)) {
        return c.json({ error: "origin_mismatch" as const }, 403);
      }
    }

    await next();
  });

  app.get("/api/health", (c) => {
    const report = deps.health();

    return report.ok ? c.json(report, 200) : c.json(report, 503);
  });

  app.get("/api/auth/session", (c) => {
    const session = deps.auth.readSession(c.req.header("cookie") ?? null);

    if (session) {
      return c.json({ state: "authenticated" as const, expiresAt: session.expiresAt });
    }

    return c.json({
      state: deps.auth.status() === "setup_required" ? ("setup_required" as const) : ("unauthenticated" as const),
    });
  });

  app.post("/api/auth/setup", bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }), async (c) => {
    const pin = await readPinBody(c);

    if (pin === null) {
      return c.json({ error: "invalid_request" as const }, 400);
    }

    const result = await deps.auth.setup(pin);

    if (!result.ok) {
      switch (result.reason) {
        case "invalid_pin":
          return c.json({ error: "invalid_pin" as const }, 400);
        case "already_configured":
          return c.json({ error: "already_configured" as const }, 409);
        default:
          return c.json({ error: "misconfigured" as const }, 503);
      }
    }

    c.header("Set-Cookie", sessionCookie(result.token, { secure: secureCookie(c) }));

    return c.json({ state: "authenticated" as const }, 201);
  });

  app.post("/api/auth/login", bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }), async (c) => {
    const pin = await readPinBody(c);

    if (pin === null) {
      return c.json({ error: "invalid_request" as const }, 400);
    }

    const key = c.get("clientKey");

    return rateLimiter.exclusive(key, async () => {
      const retryAfterSeconds = rateLimiter.retryAfterSeconds(key);

      if (retryAfterSeconds !== null) {
        c.header("Retry-After", String(retryAfterSeconds));

        return c.json({ error: "rate_limited" as const, retryAfterSeconds }, 429);
      }

      const result = await deps.auth.login(pin);

      if (!result.ok) {
        switch (result.reason) {
          case "invalid_pin":
            rateLimiter.recordFailure(key);

            return c.json({ error: "invalid_pin" as const }, 401);
          case "setup_required":
            return c.json({ error: "setup_required" as const }, 409);
          default:
            return c.json({ error: "misconfigured" as const }, 503);
        }
      }

      rateLimiter.reset(key);
      c.header("Set-Cookie", sessionCookie(result.token, { secure: secureCookie(c) }));

      return c.json({ state: "authenticated" as const }, 200);
    });
  });

  app.post("/api/auth/logout", (c) => {
    c.header("Set-Cookie", clearSessionCookie({ secure: secureCookie(c) }));

    return c.body(null, 204);
  });

  app.get("/api/usage", requireSession, (c) => c.json(deps.usage()));

  app.get("/api/codex/auth", requireSession, (c) => c.json(deps.codex.auth()));

  app.post("/api/codex/login", requireSession, async (c) => {
    try {
      await deps.codex.startLogin();
    } catch (error) {
      return codexError(c, error);
    }

    return c.json(deps.codex.auth(), 202);
  });

  app.post(
    "/api/codex/login/respond",
    requireSession,
    bodyLimit({ maxSize: MAX_LOGIN_BODY_BYTES, onError: tooLarge }),
    async (c) => {
      const value = await readStringBody(c, "value");

      if (value === null) {
        return c.json({ error: "invalid_request" as const }, 400);
      }

      try {
        deps.codex.respond(value);
      } catch (error) {
        return codexError(c, error);
      }

      return c.body(null, 204);
    },
  );

  app.delete("/api/codex/login", requireSession, (c) => {
    deps.codex.cancelLogin();

    return c.body(null, 204);
  });

  app.post("/api/codex/logout", requireSession, async (c) => {
    try {
      await deps.codex.logout();
    } catch {
      return c.json({ error: "logout_failed" as const }, 503);
    }

    return c.body(null, 204);
  });

  // 取得を試した結果まで返す。204 だけだと、失敗しても画面が成功として扱ってしまう。
  app.post("/api/codex/refresh", requireSession, async (c) => c.json({ ok: await deps.codex.refresh() }));

  app.get("/api/opencode/accounts", requireSession, (c) => c.json({ accounts: deps.opencode.list() }));

  app.get("/api/settings/fetch-intervals", requireSession, (c) => c.json({ intervals: deps.fetchIntervals.read() }));

  app.put(
    "/api/settings/fetch-intervals",
    requireSession,
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }),
    async (c) => {
      const body = await readJsonObject(c);

      if (!body) {
        return c.json({ error: "invalid_request" as const }, 400);
      }

      // 選べる値は固定の一覧だけ。任意のミリ秒を受け付けると上流を叩く回数を画面から決められてしまう。
      const provider = body.provider;
      const minutes = body.minutes;

      if (!isFetchIntervalProvider(provider) || !isFetchIntervalMinutes(minutes)) {
        return c.json({ error: "invalid_request" as const }, 400);
      }

      return c.json({ intervals: deps.fetchIntervals.write(provider, minutes) });
    },
  );

  app.post(
    "/api/opencode/accounts",
    requireSession,
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }),
    async (c) => {
      const body = await readJsonObject(c);

      if (!body) {
        return c.json({ error: "invalid_request" as const }, 400);
      }

      const result = await deps.opencode.create({
        name: body.name,
        icon: body.icon,
        apiKey: body.apiKey,
        probeModel: body.probeModel,
        probeThinking: body.probeThinking,
      });

      return result.ok ? c.json({ account: result.value }, 201) : openCodeError(c, result.error);
    },
  );

  app.put(
    "/api/opencode/accounts/:id",
    requireSession,
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }),
    async (c) => {
      const body = await readJsonObject(c);

      if (!body) {
        return c.json({ error: "invalid_request" as const }, 400);
      }

      const patch = {
        name: body.name,
        icon: body.icon,
        apiKey: body.apiKey,
        probeModel: body.probeModel,
        probeThinking: body.probeThinking,
      };

      // 部分更新。どれも無い要求は、何を変えるのか決まらないので受け付けない。
      if (
        patch.name === undefined &&
        patch.icon === undefined &&
        patch.apiKey === undefined &&
        patch.probeModel === undefined &&
        patch.probeThinking === undefined
      ) {
        return c.json({ error: "invalid_request" as const }, 400);
      }

      const result = await deps.opencode.update(c.req.param("id"), patch);

      return result.ok ? c.json({ account: result.value }, 200) : openCodeError(c, result.error);
    },
  );

  app.get("/api/probe/models", requireSession, (c) => c.json(deps.probe.models()));

  app.get("/api/codex/probe", requireSession, (c) => c.json({ codex: deps.probe.codexConfig() }));

  app.put("/api/codex/probe", requireSession, bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }), async (c) => {
    const body = await readJsonObject(c);

    if (!body) {
      return c.json({ error: "invalid_request" as const }, 400);
    }

    const result = deps.probe.setCodexConfig({ model: body.model, thinking: body.thinking });

    return result.ok ? c.json({ codex: result.value }) : probeError(c, result.error);
  });

  // 解除も状態を変える入口。PUT と同じ上限を掛け、過大な body では解除しない。
  app.delete("/api/codex/probe", requireSession, bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }), (c) => {
    const result = deps.probe.clearCodexConfig();

    return result.ok ? c.json({ codex: null }) : probeError(c, result.error);
  });

  app.post("/api/codex/check", requireSession, async (c) => {
    const result = await deps.probe.checkCodex();

    return result.ok ? c.json({ latencyMs: result.latencyMs }) : probeError(c, result.error);
  });

  app.post("/api/opencode/accounts/:id/check", requireSession, async (c) => {
    const id = c.req.param("id") ?? "";

    if (deps.opencode.list().every((account) => account.id !== id)) {
      return c.json({ error: "not_found" as const }, 404);
    }

    const result = await deps.probe.checkOpenCode(id);

    return result.ok ? c.json({ latencyMs: result.latencyMs }) : probeError(c, result.error);
  });

  app.post("/api/opencode/accounts/:id/refresh", requireSession, async (c) => {
    const result = await deps.opencode.refresh(c.req.param("id") ?? "");

    // 取得を試した結果まで返す。204 だけだと、失敗しても画面が成功として扱ってしまう。
    if (result === "not_found") {
      return c.json({ error: "not_found" as const }, 404);
    }

    return c.json({ ok: result === "ok" });
  });

  app.delete("/api/opencode/accounts/:id", requireSession, async (c) => {
    const result = await deps.opencode.remove(c.req.param("id") ?? "");

    return result.ok ? c.body(null, 204) : openCodeError(c, result.error);
  });

  app.post(
    "/api/claude/refresh",
    requireSession,
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }),
    async (c) => {
      const mode = readRefreshMode(await readJsonObject(c));

      if (mode === null) {
        return c.json({ error: "invalid_request" as const }, 400);
      }

      return c.json(await deps.claude.refresh(mode));
    },
  );

  // リセット枠は通常の更新と別に、押されたときだけ取る。
  app.post("/api/claude/reset-credits", requireSession, async (c) => c.json(await deps.claude.resetCredits()));

  app.get("/api/claude/start", requireSession, (c) => c.json(deps.claudeStart.state()));

  app.put("/api/claude/start", requireSession, bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }), async (c) => {
    const state = deps.claudeStart.saveSettings(await readJsonObject(c));

    return state === null ? c.json({ error: "invalid_request" as const }, 400) : c.json(state);
  });

  app.put(
    "/api/claude/start/enabled",
    requireSession,
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }),
    async (c) => {
      const enabled = (await readJsonObject(c))?.enabled;

      if (typeof enabled !== "boolean") {
        return c.json({ error: "invalid_request" as const }, 400);
      }

      const state = deps.claudeStart.setEnabled(enabled);

      return state === "not_configured" ? c.json({ error: "not_configured" as const }, 409) : c.json(state);
    },
  );

  // 送信を伴うので、予約と同じく 1 件ずつ。実行中に押されたら待たせずに 409 を返す。
  app.post("/api/claude/start/run", requireSession, async (c) => {
    const result = await deps.claudeStart.runNow();

    switch (result.outcome) {
      case "busy":
        return c.json({ error: "in_progress" as const }, 409);
      case "aborted":
        return c.json({ error: "unavailable" as const }, 503);
      default:
        return c.json(result);
    }
  });

  // CLI の資格情報は service が公式コマンドで破棄し、アプリは読まない。
  app.post("/api/claude/logout", requireSession, async (c) => {
    const ok = await deps.claude.logout();

    return ok ? c.body(null, 204) : c.json({ error: "logout_failed" as const }, 503);
  });

  app.post(
    "/api/gemini/refresh",
    requireSession,
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge }),
    async (c) => {
      const mode = readRefreshMode(await readJsonObject(c));

      if (mode === null) {
        return c.json({ error: "invalid_request" as const }, 400);
      }

      return c.json(await deps.gemini.refresh(mode));
    },
  );

  // token の削除と確認は service が持つ。確認で接続が残っていれば 409、確かめられなければ 503。
  app.post("/api/gemini/logout", requireSession, async (c) => {
    switch (await deps.gemini.logout()) {
      case "done":
        return c.body(null, 204);
      case "incomplete":
        return c.json({ error: "logout_incomplete" as const }, 409);
      default:
        return c.json({ error: "logout_failed" as const }, 503);
    }
  });

  return app;
}

export type AppType = ReturnType<typeof createApp>;

function firstForwarded(c: Context, name: string): string | null {
  const first = c.req.header(name)?.split(",")[0]?.trim();

  return first ? first : null;
}

/**
 * 直接公開している間はクライアントが X-Forwarded-* を偽装できる。TLS 終端を
 * 前段に置いた構成だけで読むよう、TRUST_PROXY=1 のときだけ参照する。
 */
function requestProtocol(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = firstForwarded(c, "x-forwarded-proto")?.toLowerCase();

    if (forwarded === "http" || forwarded === "https") {
      return forwarded;
    }
  }

  return new URL(c.req.url).protocol.slice(0, -1);
}

function requestHost(c: Context, trustProxy: boolean): string {
  const forwarded = trustProxy ? firstForwarded(c, "x-forwarded-host") : null;

  return forwarded ?? new URL(c.req.url).host;
}

function isSameOrigin(c: Context, trustProxy: boolean): boolean {
  const origin = c.req.header("origin");

  if (!origin) {
    return false;
  }

  try {
    return new URL(origin).origin === `${requestProtocol(c, trustProxy)}://${requestHost(c, trustProxy)}`;
  } catch {
    return false;
  }
}

function requestIsSecure(c: Context, trustProxy: boolean): boolean {
  return requestProtocol(c, trustProxy) === "https";
}

async function readPinBody(c: Context): Promise<string | null> {
  return readStringBody(c, "pin");
}

async function readStringBody(c: Context, key: string): Promise<string | null> {
  try {
    const parsed: unknown = await c.req.json();

    if (typeof parsed !== "object" || parsed === null || !(key in parsed)) {
      return null;
    }

    const value = (parsed as Record<string, unknown>)[key];

    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/** 配列や null は body の形として受け付けない。値の検証は各 API の service が持つ。 */
async function readJsonObject(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await c.req.json();

    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** 取得を起こすのは画面と手動更新だけ。body を省いた要求は自動として扱う。 */
function readRefreshMode(body: Record<string, unknown> | null): "auto" | "manual" | null {
  if (body === null || body.mode === undefined || body.mode === "auto") {
    return "auto";
  }

  return body.mode === "manual" ? "manual" : null;
}

function openCodeError(c: Context, error: OpenCodeApiError): Response {
  const status = error === "not_found" ? 404 : error === "limit_reached" ? 409 : error === "unavailable" ? 503 : 400;

  return c.json({ error }, status);
}

function probeError(c: Context, error: ProbeErrorCode | ProbeConfigError): Response {
  switch (error) {
    case "invalid_model":
    case "invalid_thinking":
    case "invalid_key":
    case "model_unavailable":
      return c.json({ error }, 400);
    case "not_configured":
    case "in_progress":
    case "limit_reached":
    case "reauth_required":
      return c.json({ error }, 409);
    default:
      return c.json({ error: "unavailable" as const }, 503);
  }
}

function codexError(c: Context, error: unknown): Response {
  if (error instanceof CodexLoginError) {
    switch (error.reason) {
      case "in_progress":
        return c.json({ error: "login_in_progress" as const }, 409);
      case "not_running":
        return c.json({ error: "login_not_running" as const }, 409);
      case "no_prompt":
        return c.json({ error: "no_prompt" as const }, 400);
      case "invalid_response":
        return c.json({ error: "invalid_response" as const }, 400);
      default:
        return c.json({ error: "unavailable" as const }, 503);
    }
  }

  // SDK の例外文は外へ出さない。分類だけを返す。
  return c.json({ error: "unavailable" as const }, 503);
}

function defaultClientKey(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = firstForwarded(c, "x-forwarded-for");

    if (forwarded) {
      return forwarded;
    }
  }

  try {
    // Bun.serve の第 2 引数 (server) が c.env に渡る前提。渡らないと requestIP を引けない。
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}
