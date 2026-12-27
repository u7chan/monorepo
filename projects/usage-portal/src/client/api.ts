import { readClaudeStartSettings, type ClaudeStartSettings } from "../shared/claude-start";
import type { FetchIntervalProvider } from "../shared/fetch-interval";
export type SessionState =
  | { state: "setup_required" }
  | { state: "unauthenticated" }
  | { state: "authenticated"; expiresAt: number };

export type AuthErrorCode =
  | "invalid_pin"
  | "already_configured"
  | "setup_required"
  | "misconfigured"
  | "rate_limited"
  | "origin_mismatch"
  | "invalid_request";

export type AuthOutcome = { ok: true } | { ok: false; error: AuthErrorCode; retryAfterSeconds?: number };

export type UsageWindow = {
  id: string;
  label: string;
  durationSeconds: number | null;
  usedPercent: number;
  resetsAt: number | null;
};

export type Trend = {
  windowId: string;
  spanMs: number;
  points: { at: number; usedPercent: number }[];
  resets: number[];
};

export type ProviderId = "codex" | "opencode-go" | "claude" | "gemini";
export type ProviderState = "loading" | "ok" | "stale" | "error";

/** 画面のヘッダーに出すアカウントの識別情報。キーは受け取らない。 */
export type UsageSourceAccount = { id: string; name: string; icon: string };

/** Codex のリセット枠。`details` が null なら期限は未取得で、回数だけが分かる。 */
export type ResetCredits = { available: number; details: { expiresAt: number | null }[] | null };

/** Claude のリセット枠（手動取得）。`credits` が null なら一度も取得できていない。 */
export type ClaudeResetCredits = {
  credits: { available: number; expiries: number[] } | null;
  capturedAt: number | null;
  error: { code: string; message: string; at: number } | null;
};

export type ClaudeResetCreditsOutcome =
  | { state: "refreshed" }
  | { state: "skipped"; reason: "logout" }
  | { state: "failed"; error: string };

export type UsageSource = {
  /** `codex` または account の uuid。 */
  id: string;
  provider: ProviderId;
  name: string;
  plan: string | null;
  account: UsageSourceAccount | null;
  state: ProviderState;
  capturedAt: number | null;
  /** この source の取得間隔。カードの文言とバーの長さに使う。 */
  fetchIntervalMs: number;
  /** 次回の取得予定。まだ決まっていなければ null。 */
  nextFetchAt: number | null;
  error: { code: string; message: string; at: number } | null;
  limitReached: boolean;
  windows: UsageWindow[];
  notes: string[];
  /** Codex のリセット枠。他の provider と、古い server の応答では null。 */
  resetCredits: ResetCredits | null;
  /** Claude のリセット枠。Claude 以外と、未取得では null。 */
  claudeResetCredits: ClaudeResetCredits | null;
  /** 窓ごとの推移。2 点未満の窓は含まれない。 */
  trends: Trend[];
  /** 窓ごとの直近 24 時間の推移。 */
  dayTrends: Trend[];
};

export type UsagePayload = { generatedAt: number; sources: UsageSource[] };

export type CodexLoginOption = { id: string; label: string };

export type CodexLoginPrompt =
  | { type: "select"; message: string; options: CodexLoginOption[] }
  | { type: "manual_code"; message: string; placeholder: string | null };

export type CodexLoginState = {
  status: "running" | "succeeded" | "failed" | "cancelled";
  instructions: string | null;
  progress: string | null;
  authUrl: string | null;
  userCode: string | null;
  prompt: CodexLoginPrompt | null;
  error: string | null;
};

export type CodexAuthState = { signedIn: boolean; login: CodexLoginState | null };

export type OpenCodeAccount = {
  id: string;
  name: string;
  icon: string;
  savedAt: number;
  /** 接続確認に使うモデルと思考レベル。未設定は両方 null。 */
  probeModel: string | null;
  probeThinking: string | null;
};

export type OpenCodeAccountInput = {
  name: string;
  icon: string;
  apiKey: string;
  probeModel?: string | null;
  probeThinking?: string | null;
};

export type OpenCodeAccountPatch = {
  name?: string;
  icon?: string;
  apiKey?: string;
  probeModel?: string | null;
  probeThinking?: string | null;
};

/** 送信に使えるモデル。既定値は持たず、保存された値だけを使う。 */
export type ProbeModel = {
  id: string;
  name: string;
  thinkingLevels: string[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
};

export type ProbeCatalog = { codex: ProbeModel[]; opencodeGo: ProbeModel[] };

export type CodexProbeConfig = { model: string; thinking: string };

export type CodexProbeOutcome = { ok: true; value: CodexProbeConfig | null } | { ok: false; error: string };

/** 取得結果。未設定 (`value: null`) と、取得できなかったこと (`null`) を区別する。 */
export type CodexProbeRead = { ok: true; value: CodexProbeConfig | null };

/** 送信の結果。応答本文は受け取らない。 */
export type ProbeCheckOutcome = { ok: true; latencyMs: number } | { ok: false; error: string };

/** Claude の手動更新・画面を開いたときの取得の結果。 */
export type ClaudeRefreshMode = "auto" | "manual";

export type ClaudeRefreshOutcome =
  | { state: "refreshed" }
  | { state: "skipped"; reason: "fresh" | "cooldown" | "logout" }
  | { state: "failed"; error: string };

/** Gemini の取得は Claude と同じ契機・同じ応答の形。 */
export type GeminiRefreshMode = ClaudeRefreshMode;
export type GeminiRefreshOutcome = ClaudeRefreshOutcome;

/** `incomplete` は token を消しても CLI が接続済みと答えた状態。`failed` は消せなかった・確かめられなかった状態。 */
export type GeminiLogoutOutcome = "done" | "incomplete" | "failed";

export type OpenCodeAccountOutcome<T> = { ok: true; value: T } | { ok: false; error: string };

export type CodexLoginOutcome = { ok: true; state: CodexAuthState } | { ok: false; error: string };

/** 認証切れは画面をログインへ戻す合図。通信失敗は `null` として区別する。 */
export type Unauthorized = { unauthorized: true };

/**
 * `hc` は validator を入れるまで POST body の型を共有できないため、応答型はここで定義する。
 * 代わりに、応答の解釈をこの module に閉じ込めて画面側から JSON を触らせない。
 */
export async function fetchSession(): Promise<SessionState> {
  const response = await fetch("/api/auth/session", { headers: { accept: "application/json" } });
  const body: unknown = await response.json();
  const state = readString(body, "state");

  if (state === "authenticated") {
    const expiresAt = readNumber(body, "expiresAt");

    if (expiresAt !== null) {
      return { state: "authenticated", expiresAt };
    }
  }

  return state === "setup_required" ? { state: "setup_required" } : { state: "unauthenticated" };
}

export async function submitPin(route: "/api/auth/setup" | "/api/auth/login", pin: string): Promise<AuthOutcome> {
  const response = await fetch(route, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ pin }),
  });

  if (response.ok) {
    return { ok: true };
  }

  const body: unknown = await response.json().catch(() => null);
  const error = readString(body, "error") as AuthErrorCode | null;
  const retryAfterSeconds = readNumber(body, "retryAfterSeconds") ?? undefined;

  return { ok: false, error: error ?? "misconfigured", retryAfterSeconds };
}

export async function logout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST" });
}

export async function fetchUsage(): Promise<UsagePayload | Unauthorized | null> {
  const response = await fetch("/api/usage", { headers: { accept: "application/json" } });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  if (!response.ok) {
    return null;
  }

  return parseUsage(await response.json().catch(() => null));
}

/** provider ごとの取得間隔。画面全体で 1 つの設定なので、ログイン後に 1 回だけ取る。 */
export async function fetchFetchIntervals(): Promise<FetchIntervals | Unauthorized | null> {
  const response = await fetch("/api/settings/fetch-intervals", { headers: { accept: "application/json" } });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  if (!response.ok) {
    return null;
  }

  return parseFetchIntervals(await response.json().catch(() => null));
}

export type FetchIntervalOutcome =
  | { ok: true; intervals: FetchIntervals }
  | { ok: false; error: "unauthorized" | "invalid" | "unavailable" };

export async function saveFetchInterval(
  provider: FetchIntervalProvider,
  minutes: number,
): Promise<FetchIntervalOutcome> {
  const response = await fetch("/api/settings/fetch-intervals", {
    method: "PUT",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ provider, minutes }),
  });
  const body: unknown = await response.json().catch(() => null);

  if (response.ok) {
    const intervals = parseFetchIntervals(body);

    return intervals ? { ok: true, intervals } : { ok: false, error: "unavailable" };
  }

  if (response.status === 401) {
    return { ok: false, error: "unauthorized" };
  }

  return { ok: false, error: response.status === 400 ? "invalid" : "unavailable" };
}

export type FetchIntervals = Record<FetchIntervalProvider, number>;

function parseFetchIntervals(body: unknown): FetchIntervals | null {
  const intervals = readObject(body, "intervals");
  const codex = readNumber(intervals, "codex");
  const openCode = readNumber(intervals, "opencode-go");

  return codex === null || openCode === null ? null : { codex, "opencode-go": openCode };
}

export async function fetchCodexAuth(): Promise<CodexAuthState | Unauthorized | null> {
  const response = await fetch("/api/codex/auth", { headers: { accept: "application/json" } });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  if (!response.ok) {
    return null;
  }

  return parseCodexAuth(await response.json().catch(() => null));
}

export async function startCodexLogin(): Promise<CodexLoginOutcome> {
  const response = await fetch("/api/codex/login", { method: "POST" });
  const body: unknown = await response.json().catch(() => null);

  if (response.ok) {
    const state = parseCodexAuth(body);

    return state ? { ok: true, state } : { ok: false, error: "unavailable" };
  }

  return { ok: false, error: readString(body, "error") ?? "unavailable" };
}

export async function respondCodexLogin(value: string): Promise<string | null> {
  const response = await fetch("/api/codex/login/respond", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ value }),
  });

  if (response.ok) {
    return null;
  }

  return readString(await response.json().catch(() => null), "error") ?? "unavailable";
}

export async function cancelCodexLogin(): Promise<void> {
  await fetch("/api/codex/login", { method: "DELETE" });
}

export async function logoutCodex(): Promise<boolean> {
  const response = await fetch("/api/codex/logout", { method: "POST" });

  return response.ok;
}

/**
 * Codex の利用枠を取得間隔を待たずに取り直す。取得に失敗したら false、通信の失敗は null、
 * 認証切れは Unauthorized として区別する。
 */
export async function refreshCodexUsage(): Promise<boolean | Unauthorized | null> {
  const response = await fetch("/api/codex/refresh", { method: "POST" });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  if (!response.ok) {
    return null;
  }

  const body: unknown = await response.json().catch(() => null);

  return typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true;
}

export async function fetchOpenCodeAccounts(): Promise<OpenCodeAccount[] | Unauthorized | null> {
  const response = await fetch("/api/opencode/accounts", { headers: { accept: "application/json" } });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  if (!response.ok) {
    return null;
  }

  const body: unknown = await response.json().catch(() => null);

  return readObjects(body, "accounts")
    .map(parseOpenCodeAccount)
    .filter((account) => account !== null);
}

export async function createOpenCodeAccount(
  input: OpenCodeAccountInput,
): Promise<OpenCodeAccountOutcome<OpenCodeAccount>> {
  return requestOpenCodeAccount("/api/opencode/accounts", { method: "POST", body: input });
}

export async function updateOpenCodeAccount(
  id: string,
  patch: OpenCodeAccountPatch,
): Promise<OpenCodeAccountOutcome<OpenCodeAccount>> {
  return requestOpenCodeAccount(`/api/opencode/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: patch });
}

export async function fetchProbeModels(): Promise<ProbeCatalog | Unauthorized | null> {
  const response = await fetch("/api/probe/models", { headers: { accept: "application/json" } });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  if (!response.ok) {
    return null;
  }

  const body: unknown = await response.json().catch(() => null);

  return { codex: readModels(body, "codex"), opencodeGo: readModels(body, "opencodeGo") };
}

export async function fetchCodexProbe(): Promise<CodexProbeRead | Unauthorized | null> {
  const response = await fetch("/api/codex/probe", { headers: { accept: "application/json" } });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  if (!response.ok) {
    return null;
  }

  return { ok: true, value: parseCodexProbe(await response.json().catch(() => null)) };
}

export async function saveCodexProbe(config: CodexProbeConfig): Promise<CodexProbeOutcome> {
  return requestCodexProbe("PUT", config);
}

export async function clearCodexProbe(): Promise<CodexProbeOutcome> {
  return requestCodexProbe("DELETE", undefined);
}

async function requestCodexProbe(
  method: "PUT" | "DELETE",
  body: CodexProbeConfig | undefined,
): Promise<CodexProbeOutcome> {
  const response = await fetch("/api/codex/probe", {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const parsed: unknown = await response.json().catch(() => null);

  if (response.ok) {
    return { ok: true, value: parseCodexProbe(parsed) };
  }

  if (response.status === 401) {
    return { ok: false, error: "unauthorized" };
  }

  return { ok: false, error: readString(parsed, "error") ?? "unavailable" };
}

export async function checkCodex(): Promise<ProbeCheckOutcome> {
  return requestProbeCheck("/api/codex/check");
}

export async function checkOpenCodeAccount(id: string): Promise<ProbeCheckOutcome> {
  return requestProbeCheck(`/api/opencode/accounts/${encodeURIComponent(id)}/check`);
}

async function requestProbeCheck(path: string): Promise<ProbeCheckOutcome> {
  const response = await fetch(path, { method: "POST" });
  const body: unknown = await response.json().catch(() => null);

  if (response.ok) {
    const latencyMs = readNumber(body, "latencyMs");

    return latencyMs === null ? { ok: false, error: "unavailable" } : { ok: true, latencyMs };
  }

  return { ok: false, error: readString(body, "error") ?? "unavailable" };
}

/**
 * 停止中のアカウントも含めて利用枠を取り直す。再契約後の再開に使う。
 * 取得に失敗したら false、通信・未知の id は null。
 */
export async function refreshOpenCodeAccount(id: string): Promise<boolean | null> {
  const response = await fetch(`/api/opencode/accounts/${encodeURIComponent(id)}/refresh`, { method: "POST" });

  if (!response.ok) {
    return null;
  }

  const body: unknown = await response.json().catch(() => null);

  return typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true;
}

/**
 * Claude の利用枠を取り直す。`auto` は前回から 15 分以内なら server が起動しない。
 * 失敗は `{ state: "failed" }`、通信の失敗は `null` として区別する。
 */
export async function refreshClaudeUsage(mode: ClaudeRefreshMode): Promise<ClaudeRefreshOutcome | Unauthorized | null> {
  const response = await fetch("/api/claude/refresh", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ mode }),
  });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  if (!response.ok) {
    return null;
  }

  return parseClaudeRefresh(await response.json().catch(() => null));
}

/**
 * Gemini の利用枠を取り直す。契機の制限は Claude と同じで、`auto` は前回から 15 分以内なら server が起動しない。
 */
export async function refreshGeminiUsage(mode: GeminiRefreshMode): Promise<GeminiRefreshOutcome | Unauthorized | null> {
  const response = await fetch("/api/gemini/refresh", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ mode }),
  });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  if (!response.ok) {
    return null;
  }

  return parseClaudeRefresh(await response.json().catch(() => null));
}

/** 手動のリセット枠取得。通常の `/api/claude/refresh` とは別に呼ぶ。 */
export async function refreshClaudeResetCredits(): Promise<ClaudeResetCreditsOutcome | Unauthorized | null> {
  const response = await fetch("/api/claude/reset-credits", {
    method: "POST",
    headers: { accept: "application/json" },
  });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  if (!response.ok) {
    return null;
  }

  return parseClaudeResetCreditsOutcome(await response.json().catch(() => null));
}

export function parseClaudeResetCreditsOutcome(body: unknown): ClaudeResetCreditsOutcome | null {
  const state = readString(body, "state");

  if (state === "refreshed") {
    return { state };
  }

  if (state === "skipped") {
    return readString(body, "reason") === "logout" ? { state, reason: "logout" } : null;
  }

  if (state === "failed") {
    return { state, error: readString(body, "error") ?? "unavailable" };
  }

  return null;
}

export function parseClaudeRefresh(body: unknown): ClaudeRefreshOutcome | null {
  const state = readString(body, "state");

  if (state === "refreshed") {
    return { state };
  }

  if (state === "skipped") {
    const reason = readString(body, "reason");

    return reason === "fresh" || reason === "cooldown" || reason === "logout" ? { state, reason } : null;
  }

  if (state === "failed") {
    return { state, error: readString(body, "error") ?? "unavailable" };
  }

  return null;
}

export type ClaudeStartRun = {
  kind: "auto" | "manual";
  slotAt: number | null;
  ranAt: number;
  outcome: "ok" | "skipped" | "failed";
  code: string | null;
  resetsAt: number | null;
};

export type ClaudeStartState = {
  settings: ClaudeStartSettings | null;
  enabled: boolean;
  failures: number;
  stoppedCode: string | null;
  running: boolean;
  /** 次に 5 時間窓が始まる時刻。動いている窓を待つ場合は、送信してよい時刻。 */
  nextStartAt: number | null;
  runs: ClaudeStartRun[];
};

export type ClaudeStartUpdate = { ok: true; state: ClaudeStartState } | { ok: false; error: string };

export type ClaudeStartRunOutcome =
  | { outcome: "ok"; resetsAt: number | null }
  | { outcome: "skipped"; code: string; resetsAt: number | null }
  | { outcome: "failed"; code: string }
  | { outcome: "error"; error: string };

export async function fetchClaudeStart(): Promise<ClaudeStartState | Unauthorized | null> {
  const response = await fetch("/api/claude/start", { headers: { accept: "application/json" } });

  if (response.status === 401) {
    return { unauthorized: true };
  }

  return response.ok ? parseClaudeStartState(await response.json().catch(() => null)) : null;
}

export async function saveClaudeStart(settings: ClaudeStartSettings): Promise<ClaudeStartUpdate> {
  return requestClaudeStart("/api/claude/start", settings);
}

export async function setClaudeStartEnabled(enabled: boolean): Promise<ClaudeStartUpdate> {
  return requestClaudeStart("/api/claude/start/enabled", { enabled });
}

async function requestClaudeStart(path: string, body: unknown): Promise<ClaudeStartUpdate> {
  const response = await fetch(path, {
    method: "PUT",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const parsed: unknown = await response.json().catch(() => null);

  if (response.ok) {
    const state = parseClaudeStartState(parsed);

    return state === null ? { ok: false, error: "unavailable" } : { ok: true, state };
  }

  return {
    ok: false,
    error: response.status === 401 ? "unauthorized" : (readString(parsed, "error") ?? "unavailable"),
  };
}

/** 送信を伴う。応答本文は受け取らず、結果の分類とリセット時刻だけを読む。 */
export async function runClaudeStart(): Promise<ClaudeStartRunOutcome> {
  const response = await fetch("/api/claude/start/run", { method: "POST", headers: { accept: "application/json" } });
  const parsed: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    return {
      outcome: "error",
      error: response.status === 401 ? "unauthorized" : (readString(parsed, "error") ?? "unavailable"),
    };
  }

  const outcome = readString(parsed, "outcome");
  const code = readString(parsed, "code") ?? "unavailable";
  const resetsAt = readNumber(parsed, "resetsAt");

  switch (outcome) {
    case "ok":
      return { outcome, resetsAt };
    case "skipped":
      return { outcome, code, resetsAt };
    case "failed":
      return { outcome, code };
    default:
      return { outcome: "error", error: "unavailable" };
  }
}

export function parseClaudeStartState(body: unknown): ClaudeStartState | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }

  const record = body as Record<string, unknown>;

  return {
    settings: record.settings === null ? null : readClaudeStartSettings(record.settings),
    enabled: record.enabled === true,
    failures: readNumber(body, "failures") ?? 0,
    stoppedCode: readString(body, "stoppedCode"),
    running: record.running === true,
    nextStartAt: readNumber(body, "nextStartAt"),
    runs: readObjects(body, "runs").flatMap((run) => {
      const kind = readString(run, "kind");
      const outcome = readString(run, "outcome");
      const ranAt = readNumber(run, "ranAt");

      if ((kind !== "auto" && kind !== "manual") || ranAt === null) {
        return [];
      }

      if (outcome !== "ok" && outcome !== "skipped" && outcome !== "failed") {
        return [];
      }

      return [
        {
          kind,
          slotAt: readNumber(run, "slotAt"),
          ranAt,
          outcome,
          code: readString(run, "code"),
          resetsAt: readNumber(run, "resetsAt"),
        },
      ];
    }),
  };
}

/** 公式 CLI のログアウトを BFF に頼む。成否だけを返し、応答本文は読まない。 */
export async function logoutClaude(): Promise<boolean> {
  const response = await fetch("/api/claude/logout", { method: "POST" });

  return response.ok;
}

/**
 * Gemini の token の削除と確認を BFF に頼む。進行中の取得を待つため、応答は最大 45 秒かかる。
 * 204 は完了、409 は削除後も接続が残った状態、それ以外（401 を含む）は失敗として扱う。
 */
export async function logoutGemini(): Promise<GeminiLogoutOutcome> {
  const response = await fetch("/api/gemini/logout", { method: "POST" });

  if (response.ok) {
    return "done";
  }

  return response.status === 409 ? "incomplete" : "failed";
}

export async function deleteOpenCodeAccount(id: string): Promise<boolean> {
  const response = await fetch(`/api/opencode/accounts/${encodeURIComponent(id)}`, { method: "DELETE" });

  return response.ok;
}

async function requestOpenCodeAccount(
  path: string,
  request: { method: "POST" | "PUT"; body: unknown },
): Promise<OpenCodeAccountOutcome<OpenCodeAccount>> {
  const response = await fetch(path, {
    method: request.method,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(request.body),
  });
  const body: unknown = await response.json().catch(() => null);

  if (response.ok) {
    const account = parseOpenCodeAccount(readObject(body, "account"));

    return account ? { ok: true, value: account } : { ok: false, error: "unavailable" };
  }

  if (response.status === 401) {
    return { ok: false, error: "unauthorized" };
  }

  return { ok: false, error: readString(body, "error") ?? "unavailable" };
}

export function parseUsage(body: unknown): UsagePayload | null {
  const sources = readObjects(body, "sources")
    .map(parseSource)
    .filter((source) => source !== null);

  if (sources.length === 0) {
    return null;
  }

  return {
    generatedAt: readNumber(body, "generatedAt") ?? Date.now(),
    sources,
  };
}

export function parseCodexAuth(body: unknown): CodexAuthState | null {
  if (typeof body !== "object" || body === null || typeof (body as { signedIn?: unknown }).signedIn !== "boolean") {
    return null;
  }

  const signedIn = (body as { signedIn: boolean }).signedIn;
  const login = (body as { login?: unknown }).login;

  return { signedIn, login: login === null || login === undefined ? null : parseLogin(login) };
}

export function parseOpenCodeAccount(body: unknown): OpenCodeAccount | null {
  const id = readString(body, "id");
  const name = readString(body, "name");
  const icon = readString(body, "icon");

  if (!id || !name || !icon) {
    return null;
  }

  return {
    id,
    name,
    icon,
    savedAt: readNumber(body, "savedAt") ?? 0,
    probeModel: readString(body, "probeModel"),
    probeThinking: readString(body, "probeThinking"),
  };
}

export function parseCodexProbe(body: unknown): CodexProbeConfig | null {
  const codex = readObject(body, "codex");
  const model = readString(codex, "model");
  const thinking = readString(codex, "thinking");

  return model && thinking ? { model, thinking } : null;
}

function readModels(body: unknown, key: string): ProbeModel[] {
  return readObjects(body, key)
    .map(parseProbeModel)
    .filter((model) => model !== null);
}

function parseProbeModel(value: unknown): ProbeModel | null {
  const id = readString(value, "id");
  const name = readString(value, "name");

  if (!id) {
    return null;
  }

  const cost = readObject(value, "cost");

  return {
    id,
    name: name ?? id,
    thinkingLevels: readStrings(value, "thinkingLevels"),
    cost: {
      input: readNumber(cost, "input") ?? 0,
      output: readNumber(cost, "output") ?? 0,
      cacheRead: readNumber(cost, "cacheRead") ?? 0,
      cacheWrite: readNumber(cost, "cacheWrite") ?? 0,
    },
  };
}

function parseSource(value: unknown): UsageSource | null {
  const id = readString(value, "id");
  const provider = readString(value, "provider");

  if (!id || (provider !== "codex" && provider !== "opencode-go" && provider !== "claude" && provider !== "gemini")) {
    return null;
  }

  const state = readString(value, "state");

  if (state !== "loading" && state !== "ok" && state !== "stale" && state !== "error") {
    return null;
  }

  const error = readObject(value, "error");

  return {
    id,
    provider,
    name: readString(value, "name") ?? id,
    plan: readString(value, "plan"),
    account: parseSourceAccount(readObject(value, "account")),
    state,
    capturedAt: readNumber(value, "capturedAt"),
    // 古い server と画面が混ざってもカードを落とさない。欠けたら既定の 10 分として描く。
    fetchIntervalMs: readNumber(value, "fetchIntervalMs") ?? 600_000,
    nextFetchAt: readNumber(value, "nextFetchAt"),
    error:
      error && readString(error, "code")
        ? {
            code: readString(error, "code") ?? "",
            message: readString(error, "message") ?? "",
            at: readNumber(error, "at") ?? 0,
          }
        : null,
    limitReached: (value as { limitReached?: unknown }).limitReached === true,
    windows: readObjects(value, "windows")
      .map(parseWindow)
      .filter((window) => window !== null),
    notes: readStrings(value, "notes"),
    resetCredits: parseResetCredits(readObject(value, "resetCredits")),
    claudeResetCredits: parseClaudeResetCredits(readObject(value, "claudeResetCredits")),
    trends: readTrends(value, "trends"),
    dayTrends: readTrends(value, "dayTrends"),
  };
}

function parseSourceAccount(value: Record<string, unknown> | null): UsageSourceAccount | null {
  const id = readString(value, "id");

  if (!id) {
    return null;
  }

  return { id, name: readString(value, "name") ?? "", icon: readString(value, "icon") ?? "" };
}

function parseResetCredits(value: Record<string, unknown> | null): ResetCredits | null {
  const available = value ? readNumber(value, "available") : null;

  if (!value || available === null || available <= 0) {
    return null;
  }

  return {
    available,
    details: Array.isArray(value.details)
      ? readObjects(value, "details").map(parseResetCreditDetail).filter(isPresent)
      : null,
  };
}

function parseClaudeResetCredits(value: Record<string, unknown> | null): ClaudeResetCredits | null {
  if (!value) {
    return null;
  }

  const credits = readObject(value, "credits");
  const available = credits ? readNumber(credits, "available") : null;
  const error = readObject(value, "error");
  const code = error ? readString(error, "code") : null;

  return {
    credits: credits && available !== null ? { available, expiries: readNumbers(credits, "expiries") } : null,
    capturedAt: readNumber(value, "capturedAt"),
    error:
      error && code ? { code, message: readString(error, "message") ?? "", at: readNumber(error, "at") ?? 0 } : null,
  };
}

function parseResetCreditDetail(value: unknown): { expiresAt: number | null } | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const expiresAt = (value as Record<string, unknown>).expiresAt;

  if (expiresAt === null) {
    return { expiresAt: null };
  }

  return typeof expiresAt === "number" && Number.isFinite(expiresAt) ? { expiresAt } : null;
}

function isPresent<T>(value: T | null): value is T {
  return value !== null;
}

function parseWindow(value: unknown): UsageWindow | null {
  const id = readString(value, "id");
  const label = readString(value, "label");
  const usedPercent = readNumber(value, "usedPercent");

  if (!id || !label || usedPercent === null) {
    return null;
  }

  return {
    id,
    label,
    durationSeconds: readNumber(value, "durationSeconds"),
    usedPercent,
    resetsAt: readNumber(value, "resetsAt"),
  };
}

function readTrends(value: unknown, key: string): Trend[] {
  return readObjects(value, key)
    .map(parseTrend)
    .filter((trend) => trend !== null);
}

function parseTrend(value: unknown): Trend | null {
  const windowId = readString(value, "windowId");
  const spanMs = readNumber(value, "spanMs");

  if (!windowId || spanMs === null || spanMs <= 0) {
    return null;
  }

  const points = readObjects(value, "points")
    .map((point) => ({ at: readNumber(point, "at"), usedPercent: readNumber(point, "usedPercent") }))
    .filter((point): point is { at: number; usedPercent: number } => point.at !== null && point.usedPercent !== null);

  return points.length < 2 ? null : { windowId, spanMs, points, resets: readNumbers(value, "resets") };
}

function parseLogin(value: unknown): CodexLoginState | null {
  const status = readString(value, "status");

  if (status !== "running" && status !== "succeeded" && status !== "failed" && status !== "cancelled") {
    return null;
  }

  return {
    status,
    instructions: readString(value, "instructions"),
    progress: readString(value, "progress"),
    authUrl: readString(value, "authUrl"),
    userCode: readString(value, "userCode"),
    prompt: parsePrompt(readObject(value, "prompt")),
    error: readString(value, "error"),
  };
}

function parsePrompt(value: Record<string, unknown> | null): CodexLoginPrompt | null {
  const type = readString(value, "type");
  const message = readString(value, "message");

  if (!value || !message) {
    return null;
  }

  if (type === "select") {
    const options = readObjects(value, "options")
      .map((option) => ({ id: readString(option, "id"), label: readString(option, "label") }))
      .filter((option): option is CodexLoginOption => option.id !== null && option.label !== null);

    return options.length === 0 ? null : { type: "select", message, options };
  }

  if (type === "manual_code") {
    return { type: "manual_code", message, placeholder: readString(value, "placeholder") };
  }

  return null;
}

function readObject(body: unknown, key: string): Record<string, unknown> | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }

  const value = (body as Record<string, unknown>)[key];

  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function readObjects(body: unknown, key: string): unknown[] {
  if (typeof body !== "object" || body === null) {
    return [];
  }

  const value = (body as Record<string, unknown>)[key];

  return Array.isArray(value) ? value : [];
}

function readStrings(body: unknown, key: string): string[] {
  return readObjects(body, key).filter((value): value is string => typeof value === "string");
}

function readNumbers(body: unknown, key: string): number[] {
  return readObjects(body, key).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
}

function readString(body: unknown, key: string): string | null {
  if (typeof body !== "object" || body === null || !(key in body)) {
    return null;
  }

  const value = (body as Record<string, unknown>)[key];

  return typeof value === "string" && value !== "" ? value : null;
}

function readNumber(body: unknown, key: string): number | null {
  if (typeof body !== "object" || body === null || !(key in body)) {
    return null;
  }

  const value = (body as Record<string, unknown>)[key];

  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
