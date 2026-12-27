import {
  loadClaudeResetCredits,
  loadProviderUsage,
  loadSamples,
  type DatabaseHandle,
  type StoredClaudeResetCredits,
} from "./db";
import { CODEX_SOURCE_ID } from "./codex/source";
import { openCodeSourceId } from "./opencode/accounts";
import { isOnDemandProvider, ON_DEMAND_REFRESH_INTERVAL_MS } from "../shared/on-demand";
import { CLAUDE_PROVIDER, CODEX_PROVIDER, GEMINI_PROVIDER, OPENCODE_PROVIDER } from "./providers";
import type { ProviderId, ResetCredits, UsageWindow } from "./providers/types";
import { decideProviderState, type ProviderState, type UsageError } from "./state";
import { DAY_TREND_SPAN_MS, trendSpanMs } from "../shared/trend-span";
import { buildTrend, type Trend } from "./trend";

/** 画面のヘッダーに出すアカウントの識別情報。キーは含めない。 */
export type UsageSourceAccount = { id: string; name: string; icon: string };

export type UsageSource = {
  /** `codex` または account の uuid。 */
  id: string;
  provider: ProviderId;
  name: string;
  plan: string | null;
  /** Codex は null。 */
  account: UsageSourceAccount | null;
  state: ProviderState;
  capturedAt: number | null;
  /** この source の取得間隔。画面はバーの長さと次回表示に使う。 */
  fetchIntervalMs: number;
  /** 次回の取得予定。まだ決まっていなければ null。 */
  nextFetchAt: number | null;
  error: UsageError | null;
  limitReached: boolean;
  windows: UsageWindow[];
  notes: string[];
  /** Codex のリセット枠。他の provider と、古い snapshot では null。 */
  resetCredits: ResetCredits | null;
  /** Claude のリセット枠（手動取得）。Claude 以外と、未取得では null。 */
  claudeResetCredits: StoredClaudeResetCredits | null;
  /** 窓ごとの推移。sample が 2 点未満の窓は含めない。 */
  trends: Trend[];
  /** 窓ごとの直近 24 時間の推移。`trends` を切り出すと点が粗いため、sample から別に間引く。 */
  dayTrends: Trend[];
};

export type UsagePayload = {
  generatedAt: number;
  sources: UsageSource[];
};

type SourceEntry = { sourceId: string; provider: ProviderId; account: UsageSourceAccount | null };

/**
 * `/api/usage` の応答を SQLite から組み立てる。上流へは取りに行かない（取得は sampler と、Claude / Gemini の更新だけ）。
 * 並びは Codex → Claude → Gemini → 登録順のアカウント。アカウントが 0 件でも Codex・Claude・Gemini の行は返す。
 */
export function createUsageReader(options: {
  db: DatabaseHandle;
  /** provider ごとの取得間隔。停止判定と応答の両方で同じ値を使う。 */
  intervalFor: (provider: ProviderId) => number;
  /** sampler の次回予定。未定なら null を返す。 */
  nextFetchAt?: (sourceId: string) => number | null;
  now: () => number;
  accounts?: () => readonly UsageSourceAccount[];
  /** Codex の履歴キー。サインイン中の ChatGPT アカウントで変わる。 */
  codexSourceId?: () => string;
}): () => UsagePayload {
  return () => {
    const now = options.now();
    const entries = collectSources(options.codexSourceId?.() ?? CODEX_SOURCE_ID, options.accounts?.() ?? []);
    const stored = loadProviderUsage(
      options.db,
      entries.map((entry) => entry.sourceId),
    );
    const claudeResetCredits = loadClaudeResetCredits(options.db);

    return {
      generatedAt: now,
      sources: entries.map((entry) => {
        const { snapshot, error } = stored.get(entry.sourceId) ?? { snapshot: null, error: null };
        const capturedAt = snapshot?.capturedAt ?? null;
        const schedule = scheduleFor(entry.provider, options.intervalFor);

        return {
          id: entry.account?.id ?? entry.provider,
          provider: entry.provider,
          // Codex・Claude・Gemini の名前と plan は snapshot 由来。アカウントは登録した名前だけを使う。
          name: entry.account?.name ?? snapshot?.name ?? PROVIDER_NAMES[entry.provider],
          plan: entry.account ? null : (snapshot?.plan ?? null),
          account: entry.account,
          state: decideProviderState({
            snapshotCapturedAt: capturedAt,
            hasError: error !== null,
            now,
            staleAfterMs: schedule.staleAfterMs,
          }),
          capturedAt,
          fetchIntervalMs: schedule.fetchIntervalMs,
          // 周期取得の無い provider は次回予定を持たない。カードのバーも出さない。
          nextFetchAt: isOnDemandProvider(entry.provider) ? null : (options.nextFetchAt?.(entry.sourceId) ?? null),
          error,
          limitReached: snapshot?.limitReached ?? false,
          windows: snapshot?.windows ?? [],
          notes: snapshot?.notes ?? [],
          resetCredits: snapshot?.resetCredits ?? null,
          claudeResetCredits: entry.provider === "claude" ? claudeResetCredits : null,
          ...readTrends(options.db, entry.sourceId, snapshot?.windows ?? [], now),
        };
      }),
    };
  };
}

function collectSources(codexSourceId: string, accounts: readonly UsageSourceAccount[]): SourceEntry[] {
  return [
    { sourceId: codexSourceId, provider: "codex", account: null },
    { sourceId: CLAUDE_PROVIDER.id, provider: "claude", account: null },
    { sourceId: GEMINI_PROVIDER.id, provider: "gemini", account: null },
    ...accounts.map((account) => ({
      sourceId: openCodeSourceId(account.id),
      provider: "opencode-go" as const,
      account,
    })),
  ];
}

const PROVIDER_NAMES: Record<ProviderId, string> = {
  codex: CODEX_PROVIDER.name,
  "opencode-go": OPENCODE_PROVIDER.name,
  claude: CLAUDE_PROVIDER.name,
  gemini: GEMINI_PROVIDER.name,
};

/**
 * 周期取得の provider は「2 間隔」を stale の閾値にする。画面を開いたときだけ取る Claude / Gemini は、
 * 取得間隔そのものを閾値にする（docs/adr/claude-integration.md、docs/adr/gemini-integration.md）。
 */
function scheduleFor(
  provider: ProviderId,
  intervalFor: (provider: ProviderId) => number,
): { fetchIntervalMs: number; staleAfterMs: number } {
  if (isOnDemandProvider(provider)) {
    return { fetchIntervalMs: ON_DEMAND_REFRESH_INTERVAL_MS, staleAfterMs: ON_DEMAND_REFRESH_INTERVAL_MS };
  }

  const intervalMs = intervalFor(provider);

  return { fetchIntervalMs: intervalMs, staleAfterMs: 2 * intervalMs };
}

/** 窓の期間と 24 時間の長い方を 1 回だけ読み、両方の推移を作る。1 窓あたり 1 クエリで済む。 */
function readTrends(
  db: DatabaseHandle,
  sourceId: string,
  windows: UsageWindow[],
  now: number,
): { trends: Trend[]; dayTrends: Trend[] } {
  const series = windows.map((window) => {
    const spanMs = trendSpanMs(window);
    const samples = loadSamples(db, sourceId, window.id, now - Math.max(spanMs, DAY_TREND_SPAN_MS));
    const build = (span: number): Trend | null =>
      buildTrend(
        window.id,
        span,
        samples.filter((sample) => sample.at >= now - span),
      );

    return { own: build(spanMs), day: build(DAY_TREND_SPAN_MS) };
  });

  return {
    trends: series.map((entry) => entry.own).filter((trend): trend is Trend => trend !== null),
    dayTrends: series.map((entry) => entry.day).filter((trend): trend is Trend => trend !== null),
  };
}
