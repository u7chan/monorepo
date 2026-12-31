/**
 * 会話 1 件の分析 (`GET /api/sessions/:id/analytics`) の投影。ターンの区切りとトークンは履歴の entry、時間と結末は
 * `run_metrics` を正とし、実行 ID で突き合わせる (集計の範囲は docs/session-analytics.md)。
 */
import type { RunMetricsRow } from "./app-db";
import { stripAttachedFiles } from "./attachments";
import {
  assistantModelLabel,
  isContextResetEntry,
  parseUsage,
  type PiSessionEntryLike,
  type PiSessionMessageLike,
} from "./pi-runtime";
import type { SecretMasker } from "./redact";
import type { AnalyticsContextPoint, AnalyticsMark, AnalyticsTurn, SessionAnalytics } from "./schema";
import { contentText } from "./session-projection";
import { normalizeTitleText, titleRequestOf } from "./session-title";

export interface SessionAnalyticsInput {
  sessionId: string;
  entries: readonly PiSessionEntryLike[];
  /** user の entry が属する実行。記録の無い旧履歴は undefined */
  runIdOf: (entry: PiSessionEntryLike) => string | undefined;
  runs: readonly RunMetricsRow[];
  /** いま実行中のラン。終了時刻の無い行を「中断」と区別する */
  activeRunId: string | undefined;
  contextWindow: number | undefined;
  masker: SecretMasker;
}

function emptyTurn(entryId: string, label: string, at: number | undefined, runId: string | undefined): AnalyticsTurn {
  return {
    entryId,
    label,
    ...(at === undefined ? {} : { at }),
    ...(runId === undefined ? {} : { runId }),
    state: "unrecorded",
    responses: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    costUsd: 0,
    models: [],
  };
}

function timingOf(
  run: RunMetricsRow | undefined,
  runId: string | undefined,
  activeRunId: string | undefined,
): Pick<AnalyticsTurn, "state" | "timing"> {
  if (runId !== undefined && runId === activeRunId) return { state: "running" };
  if (run === undefined) return { state: "unrecorded" };
  if (run.endedAt === null || run.waitMs === null || run.outcome === null) return { state: "interrupted" };
  return {
    state: run.outcome,
    timing: {
      durationMs: Math.max(0, run.endedAt - run.startedAt - run.waitMs),
      waitMs: run.waitMs,
      queueMs: Math.max(0, run.startedAt - run.sentAt),
    },
  };
}

export function projectSessionAnalytics({
  sessionId,
  entries,
  runIdOf,
  runs,
  activeRunId,
  contextWindow,
  masker,
}: SessionAnalyticsInput): SessionAnalytics {
  const runById = new Map(runs.map((run) => [run.runId, run]));
  const turns: AnalyticsTurn[] = [];
  const context: AnalyticsContextPoint[] = [];
  const marks: AnalyticsMark[] = [];
  const seenRuns = new Set<string>();

  const openTurn = (entry: PiSessionEntryLike, index: number, message: PiSessionMessageLike, runId?: string) => {
    const label =
      message.role === "user"
        ? normalizeTitleText(masker.mask(titleRequestOf(stripAttachedFiles(contentText(message.content)))))
        : "";
    const turn = emptyTurn(
      typeof entry.id === "string" && entry.id !== "" ? entry.id : `legacy-${index}`,
      label,
      typeof message.timestamp === "number" ? message.timestamp : undefined,
      runId,
    );
    Object.assign(turn, timingOf(runId === undefined ? undefined : runById.get(runId), runId, activeRunId));
    if (runId !== undefined) seenRuns.add(runId);
    turns.push(turn);
  };

  entries.forEach((entry, index) => {
    if (entry.type === "compaction" || isContextResetEntry(entry)) {
      marks.push({ kind: entry.type === "compaction" ? "compaction" : "reset", beforePoint: context.length });
      return;
    }
    const message = entry.type === "message" ? (entry.message as PiSessionMessageLike | undefined) : undefined;
    if (message === undefined) return;
    if (message.role === "user") {
      const runId = runIdOf(entry);
      // 実行中に取り込まれた追加メッセージは同じ実行の続きなので、ターンを増やさない
      if (runId !== undefined && turns.at(-1)?.runId === runId) return;
      openTurn(entry, index, message, runId);
      return;
    }
    if (message.role !== "assistant") return;
    if (turns.length === 0) openTurn(entry, index, message);
    const turn = turns[turns.length - 1];
    turn.responses += 1;
    const model = assistantModelLabel(message);
    if (model && !turn.models.includes(model)) turn.models.push(model);
    const usage = parseUsage(message.usage);
    if (usage === undefined) return;
    // pi の input はどのプロバイダーでもキャッシュ分を引いた値なので、4 区分は重ならない
    turn.tokens.input += usage.input;
    turn.tokens.output += usage.output;
    turn.tokens.cacheRead += usage.cacheRead;
    turn.tokens.cacheWrite += usage.cacheWrite;
    turn.costUsd += usage.cost.total;
    const tokens = usage.input + usage.cacheRead + usage.cacheWrite;
    // 失敗した応答は使用量が 0 になる。文脈が空になったようには見せない
    if (tokens > 0) context.push({ turn: turns.length - 1, tokens });
  });

  return {
    sessionId,
    ...(contextWindow === undefined ? {} : { contextWindow }),
    turns,
    context,
    marks,
    omittedRuns: runs.filter((run) => !seenRuns.has(run.runId) && run.runId !== activeRunId).length,
  };
}
