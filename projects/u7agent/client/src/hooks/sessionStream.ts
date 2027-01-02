import type { Dispatch, RefObject } from "react";
import type { EventEntry, SessionPayload, SessionSummary } from "../types";
import type { DiagnosticsRecorder } from "../lib/diagnostics";
import type { ChatAction } from "../lib/chatState";
import { runtimeStatusForError, type RuntimeStatus } from "./runtimeStatus";

export type SessionStreamDeps = {
  /** 再接続時の after= に使う最終 seq。イベントの適用より先に進める */
  lastSeqRef: RefObject<number>;
  dispatch: Dispatch<ChatAction>;
  applySnapshot: (payload: SessionPayload) => void;
  /** 一覧を取り直す。取得できなかったときは null (空の成功と区別する) */
  refreshSessions: () => Promise<SessionSummary[] | null>;
  setRuntimeStatus: (status: RuntimeStatus) => void;
  /** 診断用の受信記録。SSE の唯一の入口であるここで、適用前に 1 件ずつ控える */
  diagnostics: DiagnosticsRecorder;
  /** このイベントを受信した接続のセッション。切替直後の旧接続のイベントを別会話へ混ぜない */
  diagnosticsSession: string;
};

/** サーバーの heartbeat (15 秒) が 2 回分届かない長さを無音とみなす */
export const SSE_SILENCE_TIMEOUT_MS = 30_000;

/** 無音の確認周期。heartbeat 間隔より短くしないと検知が遅れる */
export const SSE_SILENCE_CHECK_MS = 5_000;

const SSE_RETRY_BASE_MS = 1_000;
const SSE_RETRY_MAX_MS = 30_000;

/**
 * 無音 (heartbeat もイベントも届かない) を切断とみなす。dev の Vite プロキシは upstream が落ちても
 * FIN を返さないため、EventSource の error だけでは半開の接続を検知できない。
 */
export function isSseSilent(lastActivityAt: number, now: number): boolean {
  return now - lastActivityAt >= SSE_SILENCE_TIMEOUT_MS;
}

/** 失敗が続くほど再接続の間隔を伸ばす。停止中に health / 一覧 / SSE を叩き続けないための上限つき */
export function nextRetryDelayMs(retryCount: number): number {
  return Math.min(SSE_RETRY_MAX_MS, SSE_RETRY_BASE_MS * 2 ** retryCount);
}

/** `EventSource.readyState`。0 = CONNECTING (ブラウザーが自動再接続中)、2 = CLOSED (諦めた) */
export const SSE_READY_CONNECTING = 0;
export const SSE_READY_CLOSED = 2;

/**
 * `EventSource` の `onerror` で何をするか。切断の検知 (thinking 末尾のクリア) は `readyState` より
 * 先に確定させ、張り直しの予約は CLOSED のときだけ行う (CONNECTING は自動再接続に任せる)。
 */
export function sseErrorDecision(readyState: number): { clearThinking: boolean; scheduleReconnect: boolean } {
  return { clearThinking: true, scheduleReconnect: readyState === SSE_READY_CLOSED };
}

/**
 * `onerror` の後始末。判断 (`sseErrorDecision`) とハンドラの呼び出しを 1 箇所に置き、
 * hook の外から実際の入口として検証できるようにする。
 */
export function handleSseError(
  source: { readyState: number },
  handlers: { onDisconnect: () => void; onReconnect: () => void },
): void {
  const decision = sseErrorDecision(source.readyState);
  if (decision.clearThinking) handlers.onDisconnect();
  if (decision.scheduleReconnect) handlers.onReconnect();
}

/**
 * recover (GET の payload 取り直し) の応答の扱い。`stale` と `superseded` は適用せず (後者は回復済み)、
 * `apply` だけ適用する (古い snapshot でカーソルと状態を巻き戻さない)。
 */
export type RecoverDecision = "apply" | "superseded" | "stale";

export function recoverDecision(input: {
  /** 取得を始めた時点の世代 / seq */
  generation: string;
  seq: number;
  /** 取得完了時点の現在値 */
  currentGeneration: string;
  currentSeq: number;
  /** 取得した payload の値 */
  payloadGeneration: string;
  payloadSeq: number;
}): RecoverDecision {
  if (input.currentGeneration !== input.generation || input.payloadGeneration !== input.generation) return "stale";
  if (input.currentSeq !== input.seq || input.payloadSeq < input.seq) return "superseded";
  return "apply";
}

export function applySessionEvent(entry: EventEntry, deps: SessionStreamDeps): void {
  const { lastSeqRef, dispatch, applySnapshot, refreshSessions, setRuntimeStatus, diagnostics, diagnosticsSession } =
    deps;
  if (Number.isFinite(entry.seq)) lastSeqRef.current = Math.max(lastSeqRef.current, entry.seq);
  // 世代は resync が運ぶ。カーソルはイベント適用と同じ順で控える (表示の再現ではなく受信の記録)
  if (entry.type === "resync") diagnostics.setGeneration(entry.data.eventGeneration);
  diagnostics.record(entry, diagnosticsSession);
  switch (entry.type) {
    case "resync":
      applySnapshot(entry.data);
      return;
    case "run_start":
      dispatch({
        type: "runStart",
        runId: entry.data.runId,
        initialSendId: entry.data.initialSendId,
        ...(entry.data.source === undefined ? {} : { source: entry.data.source }),
        prompt: entry.data.prompt,
        at: entry.at,
        startedAt: entry.data.startedAt,
      });
      // このタブで開いている会話は run_start が届くので、ポーリングを待たずに一覧 (左バーの実行中) へ出す
      // (別の会話を別タブが始めた場合は run_start が届かず、4 秒ポーリングまで一覧が古いまま)
      void refreshSessions();
      return;
    case "text":
      dispatch({
        type: "text",
        delta: entry.data.delta,
        at: entry.at,
        assistantId: entry.data.assistantId,
      });
      return;
    case "tool_start":
      dispatch({
        type: "toolStart",
        id: entry.data.id,
        ...(entry.data.assistantId === undefined ? {} : { assistantId: entry.data.assistantId }),
        name: entry.data.name,
        args: entry.data.args,
        skill: entry.data.skill,
        ...(entry.data.questions ? { questions: entry.data.questions } : {}),
        startedAt: entry.data.startedAt,
        at: entry.at,
      });
      return;
    case "tool_end":
      dispatch({
        type: "toolEnd",
        id: entry.data.id,
        isError: entry.data.isError,
        output: entry.data.output,
        ...(entry.data.endedAt !== undefined ? { endedAt: entry.data.endedAt } : {}),
        ...(entry.data.answers ? { answers: entry.data.answers } : {}),
        ...(entry.data.publish ? { publish: entry.data.publish } : {}),
        ...(entry.data.pullRequest ? { pullRequest: entry.data.pullRequest } : {}),
        ...(entry.data.githubComment ? { githubComment: entry.data.githubComment } : {}),
        ...(entry.data.githubReview ? { githubReview: entry.data.githubReview } : {}),
        ...(entry.data.githubIssue ? { githubIssue: entry.data.githubIssue } : {}),
        ...(entry.data.plan ? { plan: entry.data.plan } : {}),
      });
      return;
    case "tool_question":
      dispatch({ type: "toolQuestion", ...entry.data });
      return;
    case "tool_progress":
      dispatch({ type: "toolProgress", id: entry.data.id, text: entry.data.text });
      return;
    case "usage":
      dispatch({
        type: "usage",
        usage: entry.data.usage,
        metrics: entry.data.metrics,
        context: entry.data.context,
        assistantId: entry.data.assistantId,
      });
      return;
    case "assistant_end":
      dispatch({
        type: "assistantEnd",
        assistantId: entry.data.assistantId,
        model: entry.data.model,
      });
      return;
    case "compaction":
      dispatch({ type: "compaction", compaction: entry.data.compaction, count: entry.data.count });
      return;
    case "status":
      /**
       * state はサーバーが配る活動の種類 (thinking / tool / compacting / retry / warning)。文言とは別に持ち、
       * 光を流す条件に使う。thinking は live 専用の末尾で、キーが無いときは「クリア」を意味する。
       */
      dispatch({
        type: "status",
        state: entry.data.state,
        text: entry.data.text,
        ...(entry.data.thinking === undefined ? {} : { thinking: entry.data.thinking }),
      });
      return;
    case "run_retry":
      // 受信時刻はブラウザの Date.now()。サーバーの serverNow との差で残り時間を出す
      dispatch({
        type: "retry",
        retry: entry.data.retry,
        totalRetryCount: entry.data.totalRetryCount,
        serverNow: entry.data.serverNow,
        receivedAt: Date.now(),
      });
      return;
    case "queued":
      dispatch({
        type: "queued",
        sendId: entry.data.sendId,
        position: entry.data.position,
        queueDepth: entry.data.queueDepth,
      });
      void refreshSessions();
      return;
    case "queue_cleared":
      dispatch({ type: "queueCleared", sendIds: entry.data.sendIds });
      return;
    case "run_end":
      dispatch({
        type: "runEnd",
        runId: entry.data.runId,
        status: entry.data.status,
        queueDepth: entry.data.queueDepth,
        durationMs: entry.data.durationMs,
        error: entry.data.error,
        // 分類コードは status が error のときだけサーバーが載せる (後方互換のため undefined があり得る)
        errorCode: entry.data.errorCode,
        context: entry.data.context,
        totalRetryCount: entry.data.totalRetryCount,
        historyTail: entry.data.historyTail,
      });
      if (entry.data.status === "error" && entry.data.error) {
        setRuntimeStatus(runtimeStatusForError(new Error(entry.data.error)));
      }
      void refreshSessions();
      return;
  }
}
