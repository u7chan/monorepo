/**
 * ask_user の待機を 1 回だけ settle する。abort listener を必ず外し、回答済みの tombstone を
 * 同じ run の後からの abort で消さない (2 回目の回答が 404 に化けるのを防ぐ)。
 */
function settleQuestion(pending: PendingQuestion, finish: () => void): void {
  if (pending.settled) return;
  pending.settled = true;
  pending.detach?.();
  finish();
}

/** 待機中の候補への回答か。ツールの呼び出しの ID は別の実行で重なり得る */
function githubApprovalState(
  pending: PendingQuestion | undefined,
  publicationId: string,
): "ok" | "missing" | "answered" {
  if (pending?.github?.publicationId !== publicationId) return "missing";
  return pending.settled ? "answered" : "ok";
}

/**
 * セッションのライフサイクル (ランは HTTP から切り離して実行し、単調増加 seq で途中参加・再接続可)。永続化は session-store へ委譲し、id ごとの load / evict / delete を直列化する。
 * pi イベント変換と DTO 組立は run-events / session-projection / compaction-view / session-payload へ分離する。
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { spaceIdOf } from "./spaces";
import { APP_DIR_REL, sessionUploadsRel, workspaceAbs } from "./app-paths";
import { SANDBOX_SETUP_REQUIRED_MESSAGE, type PiBff } from "./agent";
import { assertNoFollowParentsSandbox, deleteAppDirectory } from "./conversations/sandbox-guard";
import { composePromptSnapshot } from "./session-prompt";
import { applyHandoffMove, prepareHandoffMemo, type HandoffMoveFiles, type HandoffMovePort } from "./handoff-move";
import { cleanupHistoryClear, clearedSessionMeta, confirmHistoryClear, type HistoryClearPort } from "./history-clear";
import {
  copyForkEntries,
  discardForkedSession,
  forkedSessionMeta,
  rewriteForkedEntryPaths,
  writeForkedSession,
  type ForkSessionFiles,
  type ForkSessionPort,
} from "./fork-session";
import type { AssistantMetricsRow, AssistantMetricsStore, CwdKeyStore, RunMetricsRow, RunMetricsStore } from "./app-db";
import { busyError, httpError, messageFor, type HttpError } from "./errors";
import { sandboxFailureStatus } from "./http";
import { allowsGithub, githubToolsOf, keepsGithubPublish, sameAgentSnapshot } from "./agent-snapshot";
import { allowsNaturalInvocation, type AgentCatalog } from "./agents";
import { createInvestigateRunner, type InvestigateRunner } from "./investigate-runner";
import type { InvestigateHost } from "./investigate-tool";
import { validateAskUserAnswers, type AskUserHost } from "./ask-user-tool";
import { PublishDenials } from "./publish-approval";
import type { PublishApprovalSessions } from "./publish-static-content-tool";
import type { GithubPullRequestDetails } from "./github-pull-request-card";
import { GithubApprovalEndedError, type GithubPullRequestSessions } from "./github-pull-request-tool";
import {
  NetworkAccessApprovals,
  approvalOf,
  effectiveNetworkMode,
  networkAccessMode,
  type NetworkAccessMode,
} from "./network-access";
import {
  REQUEST_NETWORK_ACCESS_TOOL_NAME,
  deriveNetworkAccessQuestions,
  networkAccessOutcome,
  normalizeNetworkAccessHost,
  type NetworkAccessHost,
  networkAccessNotificationText,
} from "./request-network-access-tool";
import { stripAttachedFiles } from "./attachments";
import { compactionsOf, recordCompactionOutcome } from "./compaction-view";
import { projectSessionDiagnostics } from "./diagnostics";
import { projectContextBreakdown } from "./context-breakdown";
import { projectSessionAnalytics } from "./session-analytics";
import { projectHistoryPage } from "./history-projection";
import type { NotificationService } from "./notifications";
import {
  CONTEXT_RESET_CUSTOM_TYPE,
  MESSAGE_REWIND_CUSTOM_TYPE,
  branchEntriesOf,
  contextUsageOf,
  discardAppendedEntry,
  historyEntriesOf,
  parseUsage,
  type PiRuntimeLike,
  type PiSessionEntryLike,
  type PiSessionEvent,
  type PiSessionLike,
  type PiSessionMessageLike,
} from "./pi-runtime";
import { maskedSource } from "./message-source";
import { createSecretMasker, type SecretMasker } from "./redact";
import { classifyRunError, composeRunError, retryWaitingText } from "./error-classify";
import { computeMessageMetrics, createRunEventBridge, type RunSettlement } from "./run-events";
import { runDurationMs } from "./run-metrics";
import { askUserWaitTotalMs } from "./wait-total";
import type { PlanHost } from "./plan-tool";
import { latestPlanOf } from "./session-plan";
import { withoutThinking } from "./live-thinking";
import { KeyedSerialLock } from "./serial-lock";
import { isGithubApproval } from "./session-record";
import type {
  CreateSessionOptions,
  PendingQuestion,
  PendingQuestionKind,
  PostMessageResultInternal,
  QueuedSend,
  RunState,
  SessionRecord,
  SessionSubscriber,
  UpdateSessionSettingsInput,
} from "./session-record";
import { historyTailOf, projectSessionPayload, projectSessionSummary } from "./session-payload";
import { batchesSteering, sdkQueueLength, takenSendIdsOf } from "./session-steering";
import { RunOutcomeSchema, type MessageSource, type RunOutcome } from "./schema";
import {
  normalizeTitleText,
  TITLE_MAX,
  TITLE_REQUEST_MAX,
  titleOriginOf,
  titleRequestOf,
  titleSummaryOf,
  settledTitleAttemptOf,
  type SessionTitleSummary,
  type TitleAttempt,
  type TitleOrigin,
} from "./session-title";
import type { TitleSummaryHost } from "./title-summary";
import { TitleSummaryQueue } from "./title-summary-queue";
import { TitleSummaryProgress } from "./title-summary-progress";
import { historyMessageCount, legacyAssistantAgentOf, truncate } from "./session-projection";
import { formatModelRef, modelLabel, parseModelRef } from "./model-ref";
import { SessionRecordWrites, entriesOf, type PersistChange } from "./session-record-writes";
import type {
  SandboxCapabilityClient,
  SandboxCopyClient,
  SandboxHandoffClient,
  SandboxMoveClient,
  SandboxWorkspaceClient,
} from "./sandbox/client";
import { SandboxRequestError } from "./sandbox/client";
import { SANDBOX_COPY_DIR_CAPABILITY, SANDBOX_NO_FOLLOW_PARENTS_CAPABILITY } from "./sandbox/protocol";
import {
  SessionDamagedError,
  SessionFileWriter,
  emptySessionSends,
  generateHandoffOperationId,
  generateSessionId,
  listSessionIds,
  prepareSessionStore,
  readSessionFile,
  readSessionMeta,
  entrySendsFromJsonl,
  readSessionSends,
  removeSessionDir,
  removeSessionHistory,
  sessionJsonlPath,
  sessionWorkdirRel,
  writeSessionMeta,
  ASSISTANT_AGENT_FIELD,
  ASSISTANT_ID_FIELD,
  SEND_ID_FIELD,
  storedAssistantAgent,
  writeSessionSends,
  type PromptSnapshot,
  type SessionEntryLike,
  type UnsentSend,
  type SessionHandoffRecord,
  type SessionMeta,
  type SessionSends,
} from "./session-store";
import type {
  AgentDef,
  AgentPayloadInfo,
  AskUserAnswer,
  AskUserQuestion,
  CompactionInfo,
  EventEntry,
  MessageMetrics,
  ModelRef,
  ResyncReason,
  RunStatus,
  SessionCompactionResult,
  SessionContextResetResponse,
  ContextBreakdown,
  SessionAnalytics,
  SessionDiagnostics,
  SessionHistoryClearResponse,
  SessionMoveResponse,
  NetworkApproval,
  SessionNotifyResponse,
  SessionPinnedResponse,
  SessionPayload,
  SessionSummary,
  ServeCommand,
  SessionTitleResponse,
  SSEEventData,
  SSEEventType,
  ThinkingLevel,
} from "./schema";

const MAX_EVENT_LOG = 2000;
const MAX_QUEUE_DEPTH = 10;
const QUEUE_DELAY_MS = 200;
const MODEL_SYNC_RETRY_MS = 200;
const SESSION_TTL_MS = 60 * 60 * 1000;
/**
 * 終了行を実行状況へ残す長さ。sweep はこの間だけ終了済みの live レコードを残し、画面も同じ長さで切る。
 * `SESSION_TTL_MS` は変えない (保持はメモリ内だけで、BFF 再起動をまたぐ台帳にはしない)。
 */
export const FINISHED_RETENTION_MS = 120 * 60 * 1000;
const SWEEP_INTERVAL_MS = 10 * 60 * 1000;
/** 引き継ぎの片付け (確定後に残った履歴の削除) が済んでいない会話の共通文言 */
const HANDOFF_CLEANUP_PENDING_MESSAGE =
  "前回の引き継ぎの片付けが残っています。会話を開いてから、もう一度お試しください";
/** 会話履歴のクリアで確定した削除 (片付け) が済んでいない会話の共通文言 */
const HISTORY_CLEANUP_PENDING_MESSAGE =
  "前回の会話履歴の片付けが残っています。会話を開いてから、もう一度お試しください";
/** クリアの確認より前に会話の状態が変わったときの共通文言 (クライアントは自動再試行しない) */
const HISTORY_CHANGED_MESSAGE = "会話履歴が別の操作で変わりました。開き直してから、もう一度お試しください";
const NO_UNTITLED_TITLE = "無題の会話";
/** 旧形式の分岐などで作業フォルダ / 添付を共有している会話を、別のスペースへ運べない理由 */
const SHARED_PLACEMENT_MESSAGE =
  "同じ作業フォルダまたは添付を共有している会話があるため、別のスペースへは引き継げません。" +
  "同じスペースへのエージェント交代だけができます";
/** 共有しているフォルダが消えているときの文言。空フォルダを作って「ファイルが消えた」ように見せない */
const SHARED_PLACEMENT_MISSING_MESSAGE =
  "共有している作業フォルダが見つかりません。分岐元の会話を開いて、作業フォルダを確かめてください";
const FORK_SOURCE_WORKDIR_MISSING_MESSAGE =
  "分岐元の作業フォルダが見つかりません。分岐元の会話を開いて、作業フォルダを確かめてください";

/** SDK の compact() が投げる既知の理由。完全一致で分類する (部分一致は別の失敗を拾い得る) */
const COMPACTION_TOO_SMALL = "Nothing to compact (session too small)";
const COMPACTION_ALREADY = "Already compacted";
const COMPACTION_CANCELLED = "Compaction cancelled";

/** compaction の失敗理由。応答の status と、終端 status イベントの文言を組で持つ */
/** リセットで AI 要約の材料から外した値。保存に失敗したときに戻す */
interface DroppedTitleMaterial {
  request: string | undefined;
  metaRequest: string | undefined;
  stale: boolean;
}

interface CompactionFailure {
  error: HttpError;
  text: string;
}

/**
 * SDK 例外を HTTP status と応答文言へ分類する。未知の例外は詳細を出さず 500 に畳む
 * (例外の文字列には API キーなどの秘密が混じり得るため、既知の 3 つ以外はそのまま配らない)。
 */
function compactionFailure(error: unknown): CompactionFailure {
  const message = messageFor(error);
  if (message === COMPACTION_TOO_SMALL) {
    const text = "まだ要約できる古い会話がありません";
    return { error: httpError(400, text), text };
  }
  if (message === COMPACTION_ALREADY) {
    const text = "コンテキストはすでに圧縮されています";
    return { error: httpError(409, text), text };
  }
  // aborted された SDK は "Compaction cancelled" を投げる。ユーザーの stop と extension の
  // cancel を区別できないため、どちらも中止として同じ文言にする
  if (message === COMPACTION_CANCELLED) {
    const text = "圧縮を中止しました";
    return { error: httpError(409, text), text };
  }
  return { error: httpError(500, "コンテキストの圧縮に失敗しました"), text: "コンテキストの圧縮に失敗しました" };
}

/**
 * 会話の作業ディレクトリ (root 相対の cwd) から serve の成功実績を引く狭い lookup。
 * AppDb が構造的に満たす (一覧の応答へ実績を載せるためだけに使う)。
 */
/** 会話データの持ち出し・全削除が読む 1 会話ぶんの行 */
export interface ConversationDataRow {
  id: string;
  meta: SessionMeta;
  /** 作業フォルダ (root 相対) */
  workdir: string;
  /** 添付の置き場 (root 相対) */
  uploads: string;
  status: RunStatus;
  /** 引き継ぎ / 履歴クリアの片付け待ち (未ロード側だけが持つ) */
  cleanupPending: boolean;
}

/** エクスポートが読む 1 会話の保存内容。片付け待ち・破損は履歴を空にして理由だけを持つ */
export interface ConversationExportSnapshot {
  meta: SessionMeta;
  entries: SessionEntryLike[];
  damagedReason?: string;
  historySuppressed?: boolean;
  unsent: UnsentSend[];
}

export interface ServeCommandLookup {
  getServeCommand(cwd: string): { cwd: string; command: string } | undefined;
}

export interface SessionStoreOptions {
  pi?: PiRuntimeLike | null;
  catalog?: AgentCatalog;
  masker?: SecretMasker | null;
  /** 会話ストアの絶対パス。未指定は永続化なし (テスト・未設定のデプロイ) */
  storeDir?: string | null;
  /** ストアの設定エラー (ワークスペース内の指定など)。あるとセッション作成を 503 で拒む */
  storeError?: string;
  /** 作業フォルダを mkdir するサンドボックスクライアント (永続化ありのとき必須) */
  workspace?: SandboxWorkspaceClient | null;
  /** 引っ越しで作業フォルダ / 添付を移すサンドボックス。未指定は移動を 503 にする (workspace スタブを広げない) */
  moveSandbox?: SandboxMoveClient | null;
  /** 分岐で作業フォルダ / 添付を複製するサンドボックス。未指定は分岐を 503 にする */
  copySandbox?: SandboxCopyClient | null;
  /** 引き継ぎメモ (HANDOFF.md) の読み書き。未指定は引き継ぎを 503 にする (同じくスタブを広げない) */
  handoffSandbox?: SandboxHandoffClient | null;
  /** 作業フォルダ削除に必要なサンドボックス機能の確認。未指定は削除を 503 にする */
  capabilities?: SandboxCapabilityClient | null;
  /** cwd をキーにする行 (secrets / serve_commands) の付け替え。未指定は付け替えない (テスト) */
  cwdKeys?: CwdKeyStore | null;
  /** serve の成功実績の参照。未指定は一覧の `serveCommand` を常に null にする (テスト) */
  serveCommands?: ServeCommandLookup | null;
  /**
   * 応答メトリクスの保存先。未指定は保存も読み戻しもしない (テスト)。
   * 読み書きは best-effort で、失敗してもランとセッションの操作は止めない
   */
  assistantMetrics?: AssistantMetricsStore | null;
  /** 実行の所要時間と結末の保存先。未指定時と失敗時の扱いは `assistantMetrics` と同じ */
  runMetrics?: RunMetricsStore | null;
  /** BFF 側のワークスペース root (作業フォルダの絶対パス解決用) */
  rootCwd?: string;
  /** 完了通知の送信先。未指定なら通知しない (テスト・未設定のデプロイ) */
  notifications?: NotificationService | null;
  /**
   * 送信対応記録の書込み。既定は `writeSessionSends` で、書込み失敗の再試行をテストするためだけに
   * 差し替えられる (SessionFileWriter の writeChunk と同じテスト用の差し込み口)
   */
  writeSends?: (storeDir: string, id: string, sends: SessionSends) => void;
  /**
   * 会話タイトルの AI 要約。未指定は要約しない (テスト・ランタイム未設定)。呼ぶかどうかの判断と
   * 試行の記録は会話ストアが持ち、ホストは設定の読み取りと 1 回の生成だけを担う。
   */
  titleSummary?: TitleSummaryHost | null;
  /**
   * AI 要約の共有実行制御。未指定はプロセス内の既定 (同時 1 件・待ち 15 秒) を使う。
   * テストは上限と待ち時間を縮めた実体を渡す。
   */
  titleSummaryQueue?: TitleSummaryQueue | null;
}

/**
 * 応答 1 件分の保存行。metrics を観測できた応答だけを渡す前提で、行にできない応答は undefined を返す。
 * provider / model が無い応答を落とすのは、列が NOT NULL で、どのモデルの速度か言えない行は集計できないため。
 */
function assistantMetricsRowOf(
  sessionId: string,
  assistantId: string,
  message: PiSessionMessageLike,
  metrics: MessageMetrics,
): AssistantMetricsRow | undefined {
  const { provider, model } = message;
  if (typeof provider !== "string" || provider === "" || typeof model !== "string" || model === "") {
    return undefined;
  }
  const usage = parseUsage(message.usage);
  return {
    sessionId,
    assistantId,
    // timestamp を持たない履歴でも行を落とさない: at は期間で絞る集計の索引として使う
    at: typeof message.timestamp === "number" ? message.timestamp : Date.now(),
    provider,
    model,
    durationMs: metrics.durationMs,
    ttftMs: metrics.ttftMs ?? null,
    inputTokens: usage?.input ?? null,
    outputTokens: usage?.output ?? null,
    cacheRead: usage?.cacheRead ?? null,
    cacheWrite: usage?.cacheWrite ?? null,
    reasoningTokens: usage?.reasoning ?? null,
    costUsd: usage?.cost.total ?? null,
    stopReason: typeof message.stopReason === "string" && message.stopReason !== "" ? message.stopReason : null,
  };
}

/** SSE のカーソル。`<generation>:<seq>` を基本とし、旧クライアントの数値のみも受ける */
export function parseEventCursor(raw: string | undefined): { generation?: string; seq: number } | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const colon = raw.indexOf(":");
  const generation = colon === -1 ? undefined : raw.slice(0, colon);
  const seqText = colon === -1 ? raw : raw.slice(colon + 1);
  const seq = Number.parseInt(seqText, 10);
  if (!Number.isFinite(seq) || seq < 0) return undefined;
  return generation ? { generation, seq } : { seq };
}

/** 会話の末尾 entry の id (分岐の境界)。entry が無ければ undefined */
function lastEntryId(entries: SessionEntryLike[]): string | undefined {
  const last = entries[entries.length - 1];
  return typeof last?.id === "string" ? last.id : undefined;
}

/**
 * 作成時に固定するエージェントのスナップショット (作成と `GET /api/skills/session` プレビューで索引を共有)。
 * 未知の id は 400。スキルの現行定義はファイル側が正で、ここには割り当てを固定しない。
 */
export function resolveAgentSkills(
  catalog: AgentCatalog,
  agentId?: string,
): {
  agent: AgentDef;
  agentInfo: AgentPayloadInfo;
  promptSnapshot: PromptSnapshot;
} {
  const selectedAgentId = agentId || catalog.builtinAgent().id;
  const agent = selectedAgentId ? catalog.getAgent(selectedAgentId) : undefined;
  if (!agent) throw httpError(400, "Agent not found");
  return {
    agent,
    agentInfo: {
      id: agent.id,
      name: agent.name,
      description: agent.description,
      // 未指定のときはキーを省略する (`[]` = すべて OFF は落とさない)
      ...(agent.commonSkillNames === undefined ? {} : { commonSkillNames: [...agent.commonSkillNames] }),
      ...(agent.builtinSkillNames === undefined ? {} : { builtinSkillNames: [...agent.builtinSkillNames] }),
      ...(agent.allowNaturalInvocationBuiltin === false ? { allowNaturalInvocationBuiltin: false } : {}),
      ...(agent.allowNaturalInvocationFile === false ? { allowNaturalInvocationFile: false } : {}),
      ...(agent.toolNames === undefined ? {} : { toolNames: [...agent.toolNames] }),
    },
    promptSnapshot: composePromptSnapshot(agent),
  };
}

/**
 * 進行中の引っ越し 1 件。同じ会話に複数が重なると移動先が違うことがあるため、会話 ID ではなく
 * 操作単位で持ち、後続の登録が先行の待機対象を隠さないようにする。
 */
interface PendingMove {
  /** 移動先スペース */
  spaceId: string;
  /** この操作の完了 (完了 / ロールバック) を待つ promise */
  settled: Promise<void>;
}

export class SessionStore {
  pi: PiRuntimeLike | null;
  catalog: AgentCatalog;
  /** SSE / ログへ出すテキストから既知の秘密値を除く (保護対象が無ければ素通し) */
  masker: SecretMasker;
  /**
   * bash の外向き TCP 443 を開いてよいセッション (メモリのみ)。abort と会話削除で未承認へ戻し、
   * 再起動では失われる (DB へ保存しない)。
   */
  networkAccess: NetworkAccessApprovals = new NetworkAccessApprovals();
  /** 断られた公開元。承認は 1 回ごとに使い切るので、拒否だけを持つ */
  private readonly publishDenials = new PublishDenials();
  /**
   * 会話ごとの user 注入回数 (拒否の抑止を解く世代)。record は引き継ぎ (move) と resolve で
   * 作り直されるため、record に持つとカウンタが 0 に戻って残った拒否と一致してしまう
   */
  private readonly inputGenerations = new Map<string, number>();
  records: Map<string, SessionRecord>;
  sweeper: ReturnType<typeof setInterval>;
  /** 会話ストアの絶対パス。null は永続化なし */
  storeDir: string | null;
  /** 作業フォルダの作成に使う。BFF は作業領域のファイルを直接触らない */
  workspace: SandboxWorkspaceClient | null;
  /** 引っ越しの物理移動に使う。null は移動を 503 にする */
  moveSandbox: SandboxMoveClient | null;
  /** 分岐のファイル複製に使う。null は分岐を 503 にする */
  copySandbox: SandboxCopyClient | null;
  /** 引き継ぎメモ (HANDOFF.md) の読み書きに使う。null は引き継ぎを 503 にする */
  handoffSandbox: SandboxHandoffClient | null;
  /** `.u7agent` 削除の前提を確かめるサンドボックス機能。null は削除を 503 にする */
  capabilities: SandboxCapabilityClient | null;
  /** 引っ越しで cwd をキーにする行を付け替えるアプリ DB。null は付け替えない */
  cwdKeys: CwdKeyStore | null;
  /** serve の成功実績。null は一覧の `serveCommand` を常に null にする */
  serveCommands: ServeCommandLookup | null;
  /** 応答メトリクスの保存先。null は保存も読み戻しもしない */
  assistantMetrics: AssistantMetricsStore | null;
  /** 実行の所要時間と結末の保存先。null は保存も読み戻しもしない */
  runMetrics: RunMetricsStore | null;
  rootCwd: string;
  /** ストア上のメタデータ。live な record の分も持つ */
  descriptors: Map<string, SessionMeta>;
  /** id ごとのライフサイクル (load / evict)。完了まで同じ id の再ロードを待たせる */
  lifecycle: Map<string, Promise<unknown>>;
  /** 未ロード会話の meta-only 更新。タイトル・通知・ピン間で保存コピーを直列化する */
  metaUpdates: KeyedSerialLock<string>;
  /** 同一会話のピン更新。save / restore / delete と競合しないよう直列化する */
  pinUpdates: KeyedSerialLock<string>;
  /** 削除予約中の id */
  deleting: Set<string>;
  /**
   * 引き継ぎの消費済み印の保存 (記録ごと)。進行中の保存を後続の受理も待ち、成功した印は待たせず、
   * 失敗した印は次の受理でやり直す (未保存のまま 202 を返さない)。
   */
  private handoffSaves: WeakMap<
    SessionRecord,
    { operationId: string; saving: Promise<string | undefined>; failed: boolean }
  >;
  /** in-flight の引っ越し (操作単位)。対象スペースの削除が根を消す前に待つ相手を引く */
  private pendingMoves: Set<PendingMove>;
  /** 全削除の実行中。新しい作成・送信・分岐・移動などを 409 で断り、進行中の操作だけを待つ */
  private resetting = false;
  private readonly modelSyncRetries = new WeakSet<SessionRecord>();
  /** 作成・分岐・履歴クリア・移動・アップロードなど、全削除が完了を待つべき進行中の操作 */
  private operations: Set<Promise<void>> = new Set();
  /** close 中は新規の利用を受け付けない */
  closing: boolean;
  /** ストアの設定エラー。永続化を有効にできない状態をセッション作成で 503 にする */
  storeError: string | undefined;
  /** sweep の二重実行を防ぐ */
  sweeping: boolean;
  /** 完了通知。null は通知なし */
  notifications: NotificationService | null;
  /** 会話タイトルの AI 要約。null は要約しない */
  titleSummary: TitleSummaryHost | null;
  /** 補助呼び出しの共有枠 (同時実行数・待ち期限) */
  titleSummaryQueue: TitleSummaryQueue;
  /** AI 要約の進行 (判定・予約・順番待ち・適用・取消)。状態の遷移はこちらが持つ */
  private readonly titleProgress: TitleSummaryProgress;
  /** 送信対応記録の書込み (テスト差し替え用) */
  writeSendsFile: (storeDir: string, id: string, sends: SessionSends) => void;
  /** 保存経路 (meta / JSONL / 送信対応記録)。順序と失敗時の扱いはこちらが持つ */
  private readonly recordWrites: SessionRecordWrites;
  /** investigate の子 runner。子は record に載せず、並列と待ち行列の在庫をここに持つ */
  investigator: InvestigateRunner;

  constructor({
    pi,
    catalog,
    masker,
    storeDir,
    storeError,
    workspace,
    moveSandbox,
    copySandbox,
    handoffSandbox,
    capabilities,
    cwdKeys,
    serveCommands,
    assistantMetrics,
    runMetrics,
    rootCwd,
    notifications,
    writeSends,
    titleSummary,
    titleSummaryQueue,
  }: SessionStoreOptions = {}) {
    if (!catalog) throw new Error("SessionStore requires an agent catalog");
    this.pi = pi || null;
    this.catalog = catalog;
    this.masker = masker ?? createSecretMasker([]);
    this.storeDir = storeDir ?? null;
    this.storeError = storeError;
    this.workspace = workspace ?? null;
    this.moveSandbox = moveSandbox ?? null;
    this.copySandbox = copySandbox ?? null;
    this.handoffSandbox = handoffSandbox ?? null;
    this.capabilities = capabilities ?? null;
    this.cwdKeys = cwdKeys ?? null;
    this.serveCommands = serveCommands ?? null;
    this.assistantMetrics = assistantMetrics ?? null;
    this.runMetrics = runMetrics ?? null;
    this.rootCwd = rootCwd ?? process.cwd();
    this.notifications = notifications ?? null;
    this.titleSummary = titleSummary ?? null;
    this.titleSummaryQueue = titleSummaryQueue ?? new TitleSummaryQueue();
    this.titleProgress = new TitleSummaryProgress({
      masker: this.masker,
      isLive: (record) => this.records.get(record.id) === record,
      assertLive: (record) => this.assertRecordLive(record),
      isBusy: (record) => this.isBusy(record),
      isRunning: (record) => this.runInProgress(record),
      persist: (record) => this.persist(record, { jsonl: false }),
      resync: (record) => {
        this.emitResync(record);
      },
      host: () => this.titleSummary,
      queue: () => this.titleSummaryQueue,
      storeDir: () => this.storeDir,
      descriptors: () => this.descriptors,
    });
    this.writeSendsFile = writeSends ?? writeSessionSends;
    this.investigator = createInvestigateRunner({
      masker: this.masker,
      // 子モードの固定はここが持つ (ツール定義と runner は mode を知らない)
      createChildSession: async (input) => {
        const pi = this.pi;
        if (!pi) throw new Error("ランタイムを利用できません");
        const created = await pi.createSession({
          mode: "investigation",
          agent: input.agent,
          cwd: input.cwd,
          ...(input.model ? { model: input.model } : {}),
          // 親の許可リストは子にも渡す (子経由で外したツールを実行させない)。子の集合はこの許可リストと
          // 読み取り専用の集合との積で、createSession 側が決める
          ...(input.toolNames === undefined ? {} : { toolNames: [...input.toolNames] }),
          ownerSessionId: input.ownerSessionId,
        });
        return created.session as PiSessionLike;
      },
    });
    this.records = new Map();
    this.descriptors = new Map();
    this.lifecycle = new Map();
    this.metaUpdates = new KeyedSerialLock();
    this.pinUpdates = new KeyedSerialLock();
    this.deleting = new Set();
    this.handoffSaves = new WeakMap();
    this.pendingMoves = new Set();
    this.closing = false;
    this.sweeping = false;
    this.recordWrites = new SessionRecordWrites({
      storeDir: () => this.storeDir,
      rootCwd: this.rootCwd,
      // クリアの確定待ちの record は旧履歴を書き戻さない (確定前にだけ戻す)
      isLive: (record) =>
        !record.clearingHistory && !this.deleting.has(record.id) && this.records.get(record.id) === record,
      rememberMeta: (meta) => {
        this.descriptors.set(meta.id, meta);
      },
      writeSendsFile: (storeDir, id, sends) => this.writeSendsFile(storeDir, id, sends),
    });
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.sweeper.unref?.();
  }

  get size(): number {
    return this.records.size;
  }

  /** store を走査して復元可能なセッションの descriptor を作る (SDK セッションは開かない) */
  async init(): Promise<void> {
    if (!this.storeDir) return;
    await prepareSessionStore(this.storeDir);
    for (const id of await listSessionIds(this.storeDir)) {
      const meta = await readSessionMeta(this.storeDir, id);
      if (meta) {
        this.descriptors.set(id, meta);
      } else {
        console.warn(`[u7agent] セッションの meta.json を読めません: ${id}`);
      }
    }
    await this.titleProgress.recoverInterruptedAttempts();
  }

  create(options: CreateSessionOptions = {}): Promise<SessionRecord> {
    return this.track(() => this.createUntracked(options));
  }

  private async createUntracked({
    spaceId: requestedSpaceId,
    agentId,
    model,
    thinkingLevel,
    notify,
    networkApproval,
    githubPublish,
  }: CreateSessionOptions): Promise<SessionRecord> {
    const spaceId = spaceIdOf(requestedSpaceId);
    if (this.closing) throw httpError(503, "サーバーを終了しています");
    if (this.storeError) throw httpError(503, `会話ストアを利用できません: ${this.storeError}`);
    if (!this.pi) {
      throw httpError(503, "ランタイムを利用できません");
    }
    // 表示用のエージェント情報は作成時にスナップショット化する (以降の定義編集を遡及させない)
    const { agent, agentInfo, promptSnapshot } = resolveAgentSkills(this.catalog, agentId);
    const id = this.storeDir ? generateSessionId(this.storeDir) : randomBytes(5).toString("hex");
    // スクラッチを作るのは永続化があるときだけ (永続化なしの既定スペースは作業フォルダのライフサイクルを持たない)
    const placement = this.placementOf({ id, spaceId });
    const workdir = placement.workdir;
    if (this.storeDir || spaceId !== "default") await this.ensureWorkdir(workdir);
    const created = await this.pi.createSession({
      agent: { ...agent },
      // 共通スキルの許可リストは注入経路 (skillsOverride) にも渡す (一覧と /skill: の解決と揃える)
      ...(agentInfo.commonSkillNames === undefined ? {} : { commonSkillNames: agentInfo.commonSkillNames }),
      // 組み込みスキルの許可リストも同じく注入経路・read の横取り・system prompt の案内へ渡す
      ...(agentInfo.builtinSkillNames === undefined ? {} : { builtinSkillNames: agentInfo.builtinSkillNames }),
      // 自然文での発火はスコープごとに索引を落とす (ビルトインは id で両方 false に倒す)
      allowNaturalInvocationBuiltin: allowsNaturalInvocation(agentInfo, "builtin"),
      allowNaturalInvocationFile: allowsNaturalInvocation(agentInfo, "file"),
      // ツールの許可リストも作成時に確定して meta へ保存する (復元はこれをスナップショットとして使う)
      ...(agentInfo.toolNames === undefined ? {} : { toolNames: agentInfo.toolNames }),
      model: model ?? agent.model,
      thinkingLevel: thinkingLevel ?? agent.thinkingLevel,
      cwd: workdir,
      // 承認の key は SDK のセッション id。永続化の有無で食い違うと、承認要求が record に届かないため、
      // 永続化なしでも同じ id を渡す (investigate の子は createChildSession が別 id を発行する)
      sessionId: id,
      // 所有権の束縛は永続化の有無に依らない (serve ツールは常に会話 id を持つ)
      ownerSessionId: id,
      promptSnapshot,
      // 参照画像の添付許可範囲。保存先はスペースで変わるため、ここで確定した値をツールへ渡す
      uploadsDirRel: placement.uploads,
    });
    const record = this.buildRecord({
      spaceId,
      id,
      session: created.session as PiSessionLike,
      agentId: agent.id,
      agent: agentInfo,
      promptSnapshot: created.promptSnapshot ?? promptSnapshot,
      workdir,
      title: "",
      createdAt: Date.now(),
      notify: notify === true,
      networkApproval: networkApproval ?? agent.networkApproval ?? "ask",
      githubPublish: githubPublish === true,
    });
    this.records.set(record.id, record);
    // 作成中の定義の変更は走査に載らず、SDK は await 前の定義で作るため、公開の時点で当てる
    this.applyModelDefinition(record, created.requestedThinkingLevel);
    if (this.storeDir) {
      record.writer = new SessionFileWriter(this.storeDir, id);
      await this.persist(record);
    }
    return record;
  }

  private buildRecord({
    spaceId = "default",
    id,
    session,
    agentId,
    agent,
    promptSnapshot,
    workdir,
    title,
    titleOrigin,
    titleAttempt,
    createdAt,
    notify,
    networkApproval,
    githubPublish = false,
    pinned = false,
  }: {
    spaceId?: string;
    id: string;
    session: PiSessionLike;
    agentId: string;
    agent: AgentPayloadInfo;
    promptSnapshot: PromptSnapshot;
    workdir: string;
    title: string;
    titleOrigin?: TitleOrigin;
    titleAttempt?: TitleAttempt;
    createdAt: number;
    notify: boolean;
    networkApproval: NetworkApproval;
    githubPublish?: boolean;
    pinned?: boolean;
  }): SessionRecord {
    // 既存タイトルは手動として保護し (titleOriginOf)、新規は空タイトルから自動生成で始まる
    const origin = titleOrigin ?? titleOriginOf({ title });
    const meta: SessionMeta = {
      spaceId,
      version: 1,
      id,
      title,
      createdAt,
      lastUsedAt: Date.now(),
      messageCount: 0,
      agentId,
      agent,
      promptSnapshot,
      ...(modelLabel(session.model) ? { model: modelLabel(session.model) } : {}),
      ...(session.thinkingLevel ? { thinkingLevel: session.thinkingLevel } : {}),
      ...(notify ? { notify: true } : {}),
      ...(networkApproval === "auto" ? { networkApproval } : {}),
      ...(githubPublish ? { githubPublish: githubToolsOf(agent) } : {}),
      ...(pinned ? { pinned: true } : {}),
      ...(titleAttempt ? { titleAttempt } : {}),
      ...(origin ? { titleOrigin: origin } : {}),
    };
    return {
      id,
      session,
      agentId,
      workdir,
      storeDir: this.storeDir ?? "",
      promptSnapshot,
      meta,
      generation: randomBytes(4).toString("hex"),
      persistTail: Promise.resolve(),
      agent,
      title,
      titleOrigin: origin,
      ...(titleAttempt ? { titleAttempt } : {}),
      createdAt,
      lastUsedAt: Date.now(),
      seq: 0,
      events: [],
      subscribers: new Set(),
      queue: [],
      run: null,
      tools: new Map(),
      toolTimings: new Map(),
      questions: new Map(),
      messageMetrics: new WeakMap(),
      savedMetrics: new Map(),
      assistantMessageIds: new WeakMap(),
      assistantMessageAgents: new WeakMap(),
      userMessageSends: new WeakMap(),
      entrySends: new Map(),
      runInitialSends: new Map(),
      injectedSends: new Set(),
      stopping: false,
      cancelling: 0,
      unsentSends: [],
      sendsDirty: false,
      compactionMeta: new Map(),
      runOutcomes: new Map(),
      changingSettings: false,
      changingAgent: false,
      agentGeneration: 0,
      clearingHistory: false,
      resettingContext: false,
      rewinding: false,
      compacting: false,
      notify,
      networkApproval,
      ...(githubPublish ? { githubGrant: {} } : {}),
      pinned,
    };
  }

  private async ensureWorkdir(workdirRel: string): Promise<void> {
    if (!workdirRel) return;
    if (!this.workspace) throw httpError(503, SANDBOX_SETUP_REQUIRED_MESSAGE);
    await this.workspace.createDir(workdirRel);
  }

  /**
   * 会話の配置 (root 相対) を決める唯一の入口。作業フォルダ / 添付は各 owner (省略 = 自分) の置き場を辿る。
   * 旧形式の分岐のみ親 id を持ち、現行の分岐は自分のスクラッチを使う。
   */
  private placementOf(meta: { id: string; spaceId?: string; workdirOwner?: string; uploadsOwner?: string }): {
    workdir: string;
    uploads: string;
  } {
    const spaceId = meta.spaceId ?? "default";
    return {
      workdir: this.scratchOf(meta.workdirOwner ?? meta.id, spaceId),
      uploads: sessionUploadsRel(meta.uploadsOwner ?? meta.id, spaceId),
    };
  }

  /**
   * 会話ごとのスクラッチ (root 相対)。root ("") になるのは永続化なしの既定スペースだけ
   * (既存のテスト・未設定デプロイ)。
   */
  private scratchOf(id: string, spaceId = "default"): string {
    return this.storeDir || spaceId !== "default" ? sessionWorkdirRel(id, spaceId) : "";
  }

  /** 添付の保存先 (root 相対)。route の添付検証はこの 1 つを通す (旧形式の共有子だけが親の置き場を共有する) */
  uploadsOf(record: SessionRecord): string {
    return this.placementOf(record.meta).uploads;
  }

  /** 作業フォルダの持ち主。省略 = 自分 */
  private workdirOwnerOf(meta: { id: string; workdirOwner?: string }): string {
    return meta.workdirOwner ?? meta.id;
  }

  /** 添付の持ち主。省略 = 自分 */
  private uploadsOwnerOf(meta: { id: string; uploadsOwner?: string }): string {
    return meta.uploadsOwner ?? meta.id;
  }

  /** セッション専用の作業フォルダと添付の置き場。共有中・置き場なしは理由を返す */
  private sessionFolderPlan(
    id: string,
    meta: SessionMeta,
    workdir: string,
    shared?: ReadonlySet<string>,
  ): { kind: "ok"; workdir: string; uploads: string } | { kind: "missing" | "shared" } {
    if (!workdir || !workdir.startsWith(`${APP_DIR_REL}/`)) return { kind: "missing" };
    const uploads = sessionUploadsRel(this.uploadsOwnerOf(meta), meta.spaceId ?? "default");
    const isShared = shared === undefined ? this.sharesPlacement(id, workdir, uploads) : shared.has(id);
    if (isShared) return { kind: "shared" };
    return { kind: "ok", workdir, uploads };
  }

  private canDeleteFilesOf(id: string, meta: SessionMeta, workdir: string, shared?: ReadonlySet<string>): boolean {
    return this.workspace !== null && this.sessionFolderPlan(id, meta, workdir, shared).kind === "ok";
  }

  /** 同じ作業フォルダ / 添付を共有している会話 ID を 1 回の走査で集める */
  private sharedPlacementIds(): Set<string> {
    const placements = [...this.placements()];
    const workdirs = new Map<string, number>();
    const uploads = new Map<string, number>();
    for (const [, placement] of placements) {
      workdirs.set(placement.workdir, (workdirs.get(placement.workdir) ?? 0) + 1);
      uploads.set(placement.uploads, (uploads.get(placement.uploads) ?? 0) + 1);
    }
    const shared = new Set<string>();
    for (const [id, placement] of placements) {
      if ((workdirs.get(placement.workdir) ?? 0) > 1 || (uploads.get(placement.uploads) ?? 0) > 1) shared.add(id);
    }
    return shared;
  }

  /**
   * 同じ作業フォルダ / 添付を共有している他の会話があるか (live / 未ロードの両方)。
   * 引き継ぎでフォルダを運ぶと共有相手の居場所を失うため、別スペース移動を止める根拠にする。
   */
  private sharesPlacement(id: string, workdir: string, uploads: string): boolean {
    for (const [otherId, placement] of this.placements()) {
      if (otherId === id) continue;
      if (placement.workdir === workdir || placement.uploads === uploads) return true;
    }
    return false;
  }

  private *placements(): Generator<[string, { workdir: string; uploads: string }]> {
    const seen = new Set<string>();
    for (const record of this.records.values()) {
      seen.add(record.id);
      const placement = this.placementOf(record.meta);
      // live の workdir は SDK へ渡した値が正 (meta とずれていても後勝ちにしない)
      yield [record.id, { workdir: record.workdir || placement.workdir, uploads: placement.uploads }];
    }
    for (const meta of this.descriptors.values()) {
      if (seen.has(meta.id)) continue;
      yield [meta.id, this.placementOf(meta)];
    }
  }

  /**
   * 未ロード会話の `load` がスクラッチを `mkdir` して欠落を隠すため、解決より先に親フォルダの存在を検査する。
   * 未知の id は何もしない (404 は解決側が返す)。
   */
  async requireForkWorkdir(id: string): Promise<void> {
    const meta = this.records.get(id)?.meta ?? this.descriptors.get(id);
    if (!meta) return;
    await this.requireForkSourceWorkdir(this.placementOf(meta).workdir);
  }

  /**
   * 共有している作業フォルダの存在確認。無ければ 409 にして空フォルダを作らない
   * (作ると「ファイルが消えた」ように見える)。
   */
  private async requireSharedWorkdir(workdir: string): Promise<void> {
    await this.requireWorkdir(workdir, SHARED_PLACEMENT_MISSING_MESSAGE);
  }

  /** 分岐元の作業フォルダの存在確認。無ければ 409 にして空フォルダを作らない */
  private async requireForkSourceWorkdir(workdir: string): Promise<void> {
    await this.requireWorkdir(workdir, FORK_SOURCE_WORKDIR_MISSING_MESSAGE);
  }

  private async requireWorkdir(workdir: string, missingMessage: string): Promise<void> {
    if (!this.workspace) throw httpError(503, SANDBOX_SETUP_REQUIRED_MESSAGE);
    try {
      await this.workspace.listFiles(workdir);
    } catch (error) {
      if (error instanceof SandboxRequestError && error.status === 404) {
        throw httpError(409, missingMessage);
      }
      throw httpError(sandboxFailureStatus(error), messageFor(error));
    }
  }

  /** 分岐の複製と失敗時の回収には、ディレクトリのコピーと symlink を辿らない削除が必要 */
  private async requireForkSandbox(): Promise<void> {
    if (!this.workspace || !this.copySandbox) throw httpError(503, SANDBOX_SETUP_REQUIRED_MESSAGE);
    if (!this.capabilities) throw httpError(503, "サンドボックスの機能を確認できないため、会話を分岐できません");
    let supported: readonly string[];
    try {
      supported = await this.capabilities.getCapabilities();
    } catch (error) {
      throw httpError(503, `サンドボックスの機能を確認できません: ${messageFor(error)}`);
    }
    if (!supported.includes(SANDBOX_COPY_DIR_CAPABILITY) || !supported.includes(SANDBOX_NO_FOLLOW_PARENTS_CAPABILITY)) {
      throw httpError(503, "サンドボックスが古く、会話を分岐できません。サンドボックスを更新してください");
    }
  }

  private async copyForkDirectory(from: string, to: string): Promise<void> {
    const copySandbox = this.copySandbox;
    if (!copySandbox) throw httpError(503, SANDBOX_SETUP_REQUIRED_MESSAGE);
    try {
      await copySandbox.copyDirectory(from, to);
    } catch (error) {
      if (error instanceof SandboxRequestError && error.status === 404) throw error;
      throw httpError(sandboxFailureStatus(error), messageFor(error));
    }
  }

  /** 分岐の途中で失敗したときに、子で複製した置き場だけを片付ける (親の置き場には触らない) */
  private async removeForkCopies(copies: readonly string[]): Promise<void> {
    const workspace = this.workspace;
    if (!workspace) return;
    for (const dir of copies) {
      try {
        await deleteAppDirectory(workspace, dir);
      } catch (error) {
        console.warn(`[u7agent] 分岐の複製を片付けられませんでした: ${messageFor(error)}`);
      }
    }
  }

  /** 未ロードならストアから復元する。deleting / closing / eviction 中の id は復元の完了を待つ */
  async resolve(id: string): Promise<SessionRecord | undefined> {
    for (;;) {
      if (this.deleting.has(id) || this.closing) return undefined;
      const pending = this.lifecycle.get(id) ?? this.metaUpdates.get(id) ?? this.pinUpdates.get(id);
      if (pending) {
        // eviction / 先行ロードの完了を待ち、状態を取り直してから判断する
        await pending.catch(() => {});
        continue;
      }
      const live = this.records.get(id);
      if (live) return live;
      const meta = this.descriptors.get(id);
      if (!meta || !this.storeDir || !this.pi) return undefined;
      const promise = this.load(meta);
      this.lifecycle.set(id, promise);
      try {
        return await promise;
      } finally {
        if (this.lifecycle.get(id) === promise) this.lifecycle.delete(id);
      }
    }
  }

  private async load(meta: SessionMeta): Promise<SessionRecord> {
    const id = meta.id;
    if (this.deleting.has(id)) throw httpError(404, "Session not found");
    // 引き継ぎ / 履歴クリアの確定後に残った履歴は、SDK セッションを作る前に片付ける。削除に失敗し続ける間は
    // 開く要求を 409 で拒否し、一覧には残す (DELETE は可能)。旧データを一瞬でも履歴へ戻さない。
    let current = meta;
    if (meta.handoffCleanup || meta.historyCleanup) {
      try {
        await removeSessionHistory(this.storeDir as string, id);
      } catch (error) {
        throw httpError(
          409,
          meta.handoffCleanup
            ? `引き継ぎの片付けが残っています。会話履歴を削除できませんでした: ${messageFor(error)}`
            : `会話履歴の片付けが残っています。旧履歴を削除できませんでした: ${messageFor(error)}`,
        );
      }
      this.deleteMetrics(id);
      current = { ...meta };
      delete current.handoffCleanup;
      delete current.historyCleanup;
      this.descriptors.set(id, current);
    }
    const { parsed } = await readSessionFile(this.storeDir as string, id);
    if (parsed.kind === "damaged") {
      throw httpError(
        409,
        `${new SessionDamagedError(parsed.reason).message} (${sessionJsonlPath(id, this.storeDir as string)})`,
      );
    }
    const entries = parsed.kind === "ok" ? parsed.entries : [];
    // 自分だけのスクラッチは作って保証し、共有している会話 (owner 付き) は作らずに存在を確かめる。
    const placement = this.placementOf(current);
    const workdir = placement.workdir;
    if (this.workdirOwnerOf(current) !== id) await this.requireSharedWorkdir(workdir);
    else await this.ensureWorkdir(workdir);
    const restored = this.restoreInputs(current, entries);
    const created = await (this.pi as PiRuntimeLike).createSession({
      sessionId: id,
      ownerSessionId: id,
      entries,
      promptSnapshot: current.promptSnapshot,
      // 共通スキルの許可リストも meta のスナップショットから渡す (定義編集を遡及させない)
      ...(current.agent.commonSkillNames === undefined ? {} : { commonSkillNames: current.agent.commonSkillNames }),
      // 組み込みスキルの許可リストも同じく meta のスナップショットから渡す
      ...(current.agent.builtinSkillNames === undefined ? {} : { builtinSkillNames: current.agent.builtinSkillNames }),
      // 自然文での発火もスナップショットから決める (旧 meta に値が無いビルトインは id で false に倒す)
      allowNaturalInvocationBuiltin: allowsNaturalInvocation(current.agent, "builtin"),
      allowNaturalInvocationFile: allowsNaturalInvocation(current.agent, "file"),
      // ツールの許可リストも定義を引き直さず、セッションのスナップショットから渡す
      ...(current.agent.toolNames === undefined ? {} : { toolNames: current.agent.toolNames }),
      model: restored.model,
      thinkingLevel: restored.thinkingLevel,
      cwd: workdir,
      // 参照画像の添付許可範囲は復元でも同じ解決から組み立てる (旧形式の共有子だけが親の置き場を共有する)
      uploadsDirRel: placement.uploads,
    });
    const session = created.session as PiSessionLike;
    if (this.deleting.has(id)) {
      session.dispose?.();
      throw httpError(404, "Session not found");
    }
    const modelRecorded = this.recordEffectiveModel(session, restored.recordedModel);
    const record = this.buildRecord({
      spaceId: current.spaceId ?? "default",
      id,
      session,
      agentId: current.agentId,
      agent: current.agent,
      promptSnapshot: current.promptSnapshot,
      workdir,
      title: current.title,
      titleOrigin: titleOriginOf(current),
      ...(current.titleAttempt ? { titleAttempt: current.titleAttempt } : {}),
      createdAt: current.createdAt,
      notify: current.notify === true,
      networkApproval: current.networkApproval ?? "ask",
      githubPublish: current.githubPublish !== undefined,
      pinned: current.pinned === true,
    });
    record.lastUsedAt = current.lastUsedAt;
    record.meta = current;
    if (current.titleRequest) record.titleRequest = current.titleRequest;
    // 実測は再起動・sweep でメモリから消えるため、DB に写した行を応答IDで引き当てる
    record.savedMetrics = this.loadSavedMetrics(id);
    this.restoreRunOutcomes(record);
    // 送信対応は JSONL の entry へ写した注記を正とする (entry の存在が証跡なので、本文や時刻での
    // 推測をしない)。未送信の記録は、その注記に載っている送信だけを保存済みとして外す
    const sends = this.storeDir ? readSessionSends(this.storeDir, id) : emptySessionSends();
    record.entrySends = entrySendsFromJsonl(entries);
    // 再起動後の payload.messages も保存済みの応答IDで対応付ける
    for (const entry of entries) {
      if (entry.type !== "message") continue;
      const message = entry.message as { role?: unknown } | undefined;
      if (message?.role === "assistant") {
        const assistantId = entry[ASSISTANT_ID_FIELD];
        if (typeof assistantId === "string" && assistantId !== "") record.assistantMessageIds.set(message, assistantId);
        const agent = storedAssistantAgent(entry[ASSISTANT_AGENT_FIELD]);
        if (agent !== undefined) record.assistantMessageAgents.set(message, agent);
      }
      const entryId = entry.id;
      const send = typeof entryId === "string" ? record.entrySends.get(entryId) : undefined;
      if (message?.role === "user" && send !== undefined) record.userMessageSends.set(message, send);
    }
    const persistedIds = new Set(
      [...record.entrySends.values()].flatMap((send) => [send.sendId, ...(send.runId ? [send.runId] : [])]),
    );
    record.unsentSends = sends.unsent.filter((item) => !persistedIds.has(item.sendId));
    record.sendsDirty = record.unsentSends.length !== sends.unsent.length;
    if (this.storeDir) {
      record.writer = new SessionFileWriter(this.storeDir, id, {
        completeBytes: parsed.kind === "ok" ? parsed.completeBytes : 0,
        entries,
        needsSeparator: parsed.kind === "ok" ? parsed.needsSeparator : false,
      });
    }
    this.records.set(id, record);
    this.applyModelDefinition(record, created.requestedThinkingLevel);
    // 予約 (pending) のまま落ちたプロセスを再開した場合、実行中の task は存在しない。
    // 永久に「実行中」と見せず、再起動で中断したことを残す (自動の再試行はしない)
    const settledAttempt = settledTitleAttemptOf(record.titleAttempt);
    if (record.titleAttempt?.state === "pending" && settledAttempt) {
      record.titleAttempt = settledAttempt;
      await this.persist(record, { jsonl: false });
    }
    // 突き合わせの結果を書き直す (書けなければ dirty のまま残り、次の persist / flush で再試行する)
    if (record.sendsDirty) this.recordWrites.writeSends(record);
    // 実効モデルのフォールバックは model_change の追記ごと保存する。件数の補正だけなら履歴は同じ
    // なので、writer を通さず meta だけを書き戻す (履歴が同じでも writer は全量を書き直す)
    const backfillCount =
      current.messageCount !== historyMessageCount(session, workspaceAbs(this.rootCwd, record.workdir));
    if (modelRecorded) await this.persist(record);
    else if (backfillCount || meta.handoffCleanup || meta.historyCleanup) await this.persist(record, { jsonl: false });
    return record;
  }

  /** JSONL の最後の model_change → meta.model → アプリ既定 の順に、利用可能なモデル内の候補を決める */
  private restoreInputs(
    meta: SessionMeta,
    entries: SessionEntryLike[],
  ): { model?: ModelRef; recordedModel?: ModelRef; thinkingLevel?: ThinkingLevel } {
    const lastModel = [...entries].reverse().find((entry) => entry.type === "model_change");
    const recordedModel =
      lastModel && typeof lastModel.provider === "string" && typeof lastModel.modelId === "string"
        ? { provider: lastModel.provider, id: lastModel.modelId }
        : undefined;
    const candidate = [recordedModel, parseModelRef(meta.model)].find(
      (reference) => reference && this.pi?.resolveModel?.(reference),
    );
    const lastThinking = [...entries].reverse().find((entry) => entry.type === "thinking_level_change");
    const thinkingLevel =
      lastThinking && typeof lastThinking.thinkingLevel === "string"
        ? (lastThinking.thinkingLevel as ThinkingLevel)
        : (meta.thinkingLevel as ThinkingLevel | undefined);
    return {
      ...(candidate ? { model: candidate } : {}),
      ...(recordedModel ? { recordedModel } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
    };
  }

  /**
   * 復元で実効モデルが保存値と変わったとき (許可リスト外 → アプリ既定) は、model_change entry を
   * 追記して次回復元で元モデルへ戻らないようにする。SDK の setModel は thinking を触るため使わない。
   */
  private recordEffectiveModel(session: PiSessionLike, recorded: ModelRef | undefined): boolean {
    const effective = session.model;
    if (!effective) return false;
    if (recorded && recorded.provider === effective.provider && recorded.id === effective.id) return false;
    const manager = session.sessionManager as
      | { appendModelChange?: (provider: string, id: string) => void }
      | undefined;
    if (!manager?.appendModelChange) return false;
    manager.appendModelChange(effective.provider, effective.id);
    return true;
  }

  /**
   * DB に写した実測を、応答ID -> 復元値の Map へ読む。読めないときに空で済ませるのは、
   * メタが出ないだけで会話は開けるため (復元は概算表示へ戻る)。
   */
  private loadSavedMetrics(id: string): Map<string, MessageMetrics> {
    const saved = new Map<string, MessageMetrics>();
    const store = this.assistantMetrics;
    if (!store) return saved;
    try {
      for (const row of store.loadAssistantMetrics(id)) {
        const metrics = computeMessageMetrics({
          durationMs: row.durationMs,
          ...(row.ttftMs === null ? {} : { ttftMs: row.ttftMs }),
          outputTokens: row.outputTokens ?? undefined,
        });
        if (metrics) saved.set(row.assistantId, metrics);
      }
    } catch {
      saved.clear();
    }
    return saved;
  }

  /**
   * 応答 1 件分の実測を DB へ写す。message_end の通知中に書かないのは、JSONL の保存と同じく
   * 履歴の確定と順序を合わせる必要がないため。失敗してもランは止めず、status にも載せない。
   */
  private queueAssistantMetrics(
    record: SessionRecord,
    assistantId: string,
    message: PiSessionMessageLike,
    metrics: MessageMetrics,
  ): void {
    const store = this.assistantMetrics;
    if (!store) return;
    const row = assistantMetricsRowOf(record.id, assistantId, message, metrics);
    if (!row) return;
    queueMicrotask(() => {
      // 削除済みの会話へ書き戻さない (行だけが孤児として残る)
      if (this.deleting.has(record.id) || this.records.get(record.id) !== record) return;
      try {
        store.recordAssistantMetrics(row);
      } catch (error) {
        console.warn(`[u7agent] assistant metrics save failed: ${this.masker.mask(messageFor(error))}`);
      }
    });
  }

  /** 終了を記録できなかった実行は所要時間が決まらないため、結末を載せない */
  private restoreRunOutcomes(record: SessionRecord): void {
    try {
      for (const row of this.runMetrics?.loadRunMetrics(record.id) ?? []) {
        if (row.endedAt === null || row.waitMs === null || row.outcome === null) continue;
        record.runInitialSends.set(row.runId, row.initialSendId);
        record.runOutcomes.set(row.runId, {
          durationMs: Math.max(0, row.endedAt - row.startedAt - row.waitMs),
          outcome: row.outcome,
        });
      }
    } catch (error) {
      console.warn(`[u7agent] run metrics load failed: ${this.masker.mask(messageFor(error))}`);
    }
  }

  private recordRunMetrics(
    record: SessionRecord,
    run: RunState,
    sentAt: number,
    end?: { endedAt: number; waitMs: number; outcome: RunOutcome },
  ): void {
    // `deleting` では止めない: 削除が途中で失敗すると会話は残り、終了だけが記録から欠ける
    if (this.records.get(record.id) !== record) return;
    try {
      this.runMetrics?.recordRunMetrics({
        sessionId: record.id,
        runId: run.id,
        initialSendId: run.initialSendId,
        sentAt,
        startedAt: run.startedAt,
        endedAt: end?.endedAt ?? null,
        waitMs: end?.waitMs ?? null,
        outcome: end?.outcome ?? null,
        copied: false,
      });
    } catch (error) {
      console.warn(`[u7agent] run metrics save failed: ${this.masker.mask(messageFor(error))}`);
    }
  }

  /** 履歴の削除が成功した後にだけ呼ぶ。先に消すと、残った履歴から引けない行だけが消える */
  private deleteMetrics(id: string): void {
    try {
      this.assistantMetrics?.deleteAssistantMetrics(id);
      this.runMetrics?.deleteRunMetrics(id);
    } catch (error) {
      // 孤児行は残り得るが、セッションの削除を失敗にしない
      console.warn(`[u7agent] metrics delete failed: ${this.masker.mask(messageFor(error))}`);
    }
  }

  /** 実行中でも切り替えられ、通知するかどうかは finish 時点の値で決まる。 */
  async setNotify(id: string, notify: boolean): Promise<SessionNotifyResponse | undefined> {
    // 復元中の id は完了を待つ (descriptor を先に書き換えると load の meta で上書きされる)
    const pending = this.lifecycle.get(id);
    if (pending) await pending.catch(() => {});
    const live = this.records.get(id);
    if (live) {
      live.notify = notify;
      // 成否は今回の保存の戻り値で判定する (persistError は過去の不調を保持し得る)
      const failure = await this.persist(live, { jsonl: false });
      if (failure !== undefined) throw httpError(500, `会話の保存に失敗しました: ${failure}`);
      return { sessionId: live.id, notify: live.notify };
    }
    return this.updateUnloadedMeta(
      id,
      (meta) => {
        if (notify) meta.notify = true;
        else delete meta.notify;
      },
      { sessionId: id, notify },
    );
  }

  /**
   * 会話の通信モード。実行中でも切り替えられ、次の exec から効く。確認へ戻したら以前の承認も捨て、
   * 自動へ変えたら待機中の承認カードも許可として進める。
   */
  async setNetworkApproval(record: SessionRecord, networkApproval: NetworkApproval): Promise<void> {
    this.assertRecordLive(record);
    if (networkAccessMode() !== "ask") {
      throw httpError(409, "この環境では通信モードを変更できません（PI_SANDBOX_NETWORK_POLICY で固定されています）");
    }
    const previous = record.networkApproval;
    record.networkApproval = networkApproval;
    // 同じ値でも保存は省かない (前回の保存に失敗していると、再起動で古いモードへ戻るため)
    if (previous !== networkApproval && networkApproval === "ask") this.networkAccess.revoke(record.id);
    const failure = await this.persist(record, { jsonl: false });
    if (failure !== undefined) {
      // 保存できなくても確認へは倒したままにする (閉じる向きの変更を取り消さない)
      if (networkApproval === "auto" && previous !== "auto") {
        record.networkApproval = previous;
        // 失敗した保存も一覧の射影へ自動を残すため、戻した値で書き直す
        await this.persist(record, { jsonl: false });
      }
      this.emitResync(record);
      throw httpError(500, `会話の保存に失敗しました: ${this.masker.mask(failure)}`);
    }
    if (record.networkApproval === "auto") {
      for (const [toolCallId, pending] of record.questions) {
        if (pending.kind !== "network_access" || pending.settled) continue;
        this.answerQuestion(record, toolCallId, [{ index: 0, approval: true }]);
      }
    }
    this.emitResync(record);
  }

  /** 「GitHub 連携」の切替。オフは承認待ちを無効にし、保存に失敗してもオフのままにする */
  async setGithubPublish(record: SessionRecord, enabled: boolean): Promise<void> {
    this.assertRecordLive(record);
    const opened = enabled && record.githubGrant === undefined;
    if (opened) record.githubGrant = {};
    if (!enabled) {
      delete record.githubGrant;
      this.endGithubApprovals(record, "off");
    }
    const failure = await this.persist(record, { jsonl: false });
    if (failure !== undefined) {
      if (opened) {
        delete record.githubGrant;
        this.endGithubApprovals(record, "off");
        await this.persist(record, { jsonl: false });
      }
      this.emitResync(record);
      throw httpError(500, `会話の保存に失敗しました: ${this.masker.mask(failure)}`);
    }
    this.emitResync(record);
  }

  /** 設定で止めたか App が変わったとき、会話のオン / オフは保ったまま、承認待ちだけを無効にする */
  revokeGithubApprovals(): void {
    for (const record of this.records.values()) {
      if (record.githubGrant === undefined) continue;
      record.githubGrant = {};
      this.endGithubApprovals(record, "off");
    }
  }

  private endGithubApprovals(record: SessionRecord, reason: GithubApprovalEndedError["reason"], id?: string): void {
    for (const [toolCallId, pending] of record.questions) {
      if (!isGithubApproval(pending.kind) || pending.settled) continue;
      if (id !== undefined && id !== toolCallId) continue;
      record.questions.delete(toolCallId);
      settleQuestion(pending, () => pending.reject(new GithubApprovalEndedError(reason)));
    }
  }

  /** ランタイムが使えない間も更新できるよう、SDK セッションは開かない。 */
  private updateUnloadedMeta<T>(id: string, update: (meta: SessionMeta) => void, response: T): Promise<T | undefined> {
    return this.metaUpdates.run(id, async () => {
      if (this.deleting.has(id) || this.closing) return undefined;
      // 待機前に読んだ descriptor を使うと、先行した更新を上書きしてしまう。
      const meta = this.descriptors.get(id);
      if (!meta || !this.storeDir) return undefined;
      const updated: SessionMeta = { ...meta };
      update(updated);
      const storeDir = this.storeDir;
      const write = (async () => {
        await writeSessionMeta(storeDir, updated);
        this.descriptors.set(id, updated);
      })();
      this.lifecycle.set(id, write);
      try {
        await write;
      } catch (error) {
        throw httpError(500, `会話の保存に失敗しました: ${messageFor(error)}`);
      } finally {
        if (this.lifecycle.get(id) === write) this.lifecycle.delete(id);
      }
      return response;
    });
  }

  /** ピン留めは SDK の設定・履歴・最終使用時刻に触れず、live / 未ロードとも meta だけを更新する。 */
  setPinned(id: string, pinned: boolean): Promise<SessionPinnedResponse | undefined> {
    return this.pinUpdates.run(id, () => this.setPinnedState(id, pinned));
  }

  private async setPinnedState(id: string, pinned: boolean): Promise<SessionPinnedResponse | undefined> {
    if (this.deleting.has(id) || this.closing) return undefined;
    // 復元中の id は完了を待ち、古い descriptor から作った record で更新を上書きしない。
    const pending = this.lifecycle.get(id);
    if (pending) await pending.catch(() => {});
    if (this.deleting.has(id) || this.closing) return undefined;
    const live = this.records.get(id);
    if (live) {
      const previous = live.pinned;
      live.pinned = pinned;
      const failure = await this.persist(live, { jsonl: false });
      if (failure) {
        live.pinned = previous;
        if (previous) live.meta.pinned = true;
        else delete live.meta.pinned;
        this.descriptors.set(id, live.meta);
        // 後続の通常保存が失敗した変更を引き継がないよう、旧値も直列化して確定する。
        await this.persist(live, { jsonl: false });
        throw httpError(500, `会話の保存に失敗しました: ${failure}`);
      }
      return { sessionId: live.id, pinned: live.pinned };
    }
    return this.updateUnloadedMeta(
      id,
      (meta) => {
        if (pinned) meta.pinned = true;
        else delete meta.pinned;
      },
      { sessionId: id, pinned },
    );
  }

  /** 通知トグルと同様、実行中でも改名できる。 */
  async setTitle(id: string, title: string): Promise<SessionTitleResponse | undefined> {
    // 自動タイトルと同じ正規化を 1 行に収める (改行を持つ名前が一覧の行を崩さないように)
    const next = truncate(this.masker.mask(title).replace(/\s+/g, " ").trim(), TITLE_MAX);
    if (!next) throw httpError(400, "title is required");
    // 復元中の id は完了を待つ (descriptor を先に書き換えると load の meta で上書きされる)
    const pending = this.lifecycle.get(id);
    if (pending) await pending.catch(() => {});
    const live = this.records.get(id);
    if (live) {
      live.title = next;
      // 手動改名を正とする。進行中の AI 要約は費用をかけ続けないよう取り消し、届いた結果も捨てる
      live.titleOrigin = "manual";
      this.titleProgress.cancel(live);
      // 成否は今回の保存の戻り値で判定する (persistError は過去の不調を保持し得る)
      const failure = await this.persist(live, { jsonl: false });
      if (failure !== undefined) throw httpError(500, `会話の保存に失敗しました: ${failure}`);
      return { sessionId: live.id, title: live.title };
    }
    return this.updateUnloadedMeta(
      id,
      (meta) => {
        meta.title = next;
        meta.titleOrigin = "manual";
      },
      { sessionId: id, title: next },
    );
  }

  async updateSettings(record: SessionRecord, input: UpdateSessionSettingsInput): Promise<SessionPayload> {
    this.assertRecordLive(record);
    if (
      this.isBusy(record) ||
      record.session.isStreaming ||
      record.session.isIdle === false ||
      record.changingSettings
    ) {
      throw httpError(409, "Session settings cannot be changed while the session is busy");
    }
    if (!this.pi) {
      throw httpError(503, "ランタイムを利用できません");
    }

    // この後の 400 でも差し替えは残るため、ここで配る
    if (this.applyModelDefinition(record)) this.emitResync(record);
    // available へ厳密照合し、暗黙のフォールバックはしない
    const modelObject = input.model ? this.pi.resolveModel?.(input.model) : undefined;
    if (input.model && !modelObject) {
      throw httpError(400, `Model is not available: ${formatModelRef(input.model)}`);
    }
    const { session } = record;
    // フラグは変更開始前に同期的に予約する (await 後だと送信が割り込む)。
    record.changingSettings = true;
    try {
      if (input.model) {
        // モデルだけの変更では現在の実効 Effort を退避し、切替後に再適用する。SDK が非対応値を補正する。
        const previousThinking = session.thinkingLevel;
        await session.setModel(modelObject, { persist: false });
        // await の間の切替先の変更は、切り替え前のモデルを見る走査では拾えない
        this.applyModelDefinition(record);
        session.setThinkingLevel(input.thinkingLevel ?? previousThinking ?? "medium", { persist: false });
      } else if (input.thinkingLevel) {
        session.setThinkingLevel(input.thinkingLevel, { persist: false });
      }
    } finally {
      record.changingSettings = false;
    }

    record.lastUsedAt = Date.now();
    await this.persist(record);
    // 実効値 (SDK 補正後) を正として、購読中の全クライアントへ同期する
    return this.emitResync(record);
  }

  /**
   * エージェントの交代。文脈が空のときだけ、同じ SDK セッションを新しいスナップショットで
   * 作り直す。履歴・タイトル・モデル / Effort は変えない (モデルは設定変更の経路が担う)。
   */
  async changeAgent(
    record: SessionRecord,
    options: { agentId: string; expectSpaceId: string },
  ): Promise<SessionPayload> {
    // 先行の交代を待たずに拒否する。待つと確定後の 200 になり、変更中の要求を弾けない
    if (record.changingAgent) {
      throw httpError(409, "エージェントを交代しています。完了してからやり直してください");
    }
    if (record.changingSettings) {
      throw httpError(409, "設定変更中はエージェントを交代できません");
    }
    // 送信・設定変更・別の交代を同期的に止める (await の後に立てると割り込まれる)
    record.changingAgent = true;
    record.changingSettings = true;
    try {
      return await this.track(() => this.changeAgentUntracked(record, options));
    } finally {
      record.changingSettings = false;
      record.changingAgent = false;
    }
  }

  private async changeAgentUntracked(
    record: SessionRecord,
    options: { agentId: string; expectSpaceId: string },
  ): Promise<SessionPayload> {
    this.assertRecordLive(record);
    // 未知・削除済みは待機の前に 400 にする (定義の解決に副作用は無い)
    const resolved = resolveAgentSkills(this.catalog, options.agentId);
    // 先行の load / 引っ越し / メタ更新を待ってから適用する (リセットと同じ待機)
    for (const pending of [
      this.lifecycle.get(record.id),
      this.metaUpdates.get(record.id),
      this.pinUpdates.get(record.id),
    ]) {
      if (pending) await pending.catch(() => {});
    }
    return this.applyAgentChange(record, resolved, options.expectSpaceId);
  }

  /** 待機の後に条件を確かめ直し、SDK の差し替えと保存を 1 つの操作にする */
  private async applyAgentChange(
    record: SessionRecord,
    resolved: ReturnType<typeof resolveAgentSkills>,
    expectSpaceId: string,
  ): Promise<SessionPayload> {
    this.assertRecordLive(record);
    // 待機中に引っ越しが確定していたら、移動先の会話へ効かせない (リセットと同じ 404)
    if ((this.spaceOfId(record.id) ?? "default") !== expectSpaceId) throw httpError(404, "Session not found");
    const { session } = record;
    const awaiting = [...record.questions.values()].some((pending) => !pending.settled);
    // changingSettings はこの操作自身が立てているため、busy 判定には含めない
    if (this.isBusy(record) || session.isStreaming || session.isIdle === false || record.stopping || awaiting) {
      throw httpError(
        409,
        "実行中・回答待ち・キュー待ち・圧縮中・設定変更中・停止処理中はエージェントを交代できません",
      );
    }
    if (record.meta.handoffCleanup) throw httpError(409, HANDOFF_CLEANUP_PENDING_MESSAGE);
    if (record.meta.historyCleanup) throw httpError(409, HISTORY_CLEANUP_PENDING_MESSAGE);
    if (session.messages.length > 0) {
      throw httpError(
        409,
        "コンテキストが残っているためエージェントを交代できません。コンテキストをクリアしてからやり直してください",
      );
    }
    // 同じ定義なら変更不要だが、上の拒否条件は同じように返す (no-op で busy / 文脈ありを迂回させない)。
    // イベントは発行せず、現在の payload をそのまま返す
    if (sameAgentSnapshot(record, { agent: resolved.agentInfo, promptSnapshot: resolved.promptSnapshot })) {
      return this.payload(record);
    }
    await this.replaceAgentSnapshot(record, resolved);
    return this.emitResync(record);
  }

  /** 文脈が空の SDK セッションを `resolved` の定義で作り直す。排他と配信は呼び出し側が持つ */
  private async replaceAgentSnapshot(
    record: SessionRecord,
    resolved: ReturnType<typeof resolveAgentSkills>,
  ): Promise<void> {
    const pi = this.pi;
    if (!pi) throw httpError(503, "ランタイムを利用できません");
    const { session } = record;
    await this.recordWrites.drain(record);
    const entries = entriesOf(session);
    const created = await pi.createSession({
      sessionId: record.id,
      ownerSessionId: record.id,
      entries,
      promptSnapshot: resolved.promptSnapshot,
      ...(resolved.agentInfo.commonSkillNames === undefined
        ? {}
        : { commonSkillNames: resolved.agentInfo.commonSkillNames }),
      ...(resolved.agentInfo.builtinSkillNames === undefined
        ? {}
        : { builtinSkillNames: resolved.agentInfo.builtinSkillNames }),
      allowNaturalInvocationBuiltin: allowsNaturalInvocation(resolved.agentInfo, "builtin"),
      allowNaturalInvocationFile: allowsNaturalInvocation(resolved.agentInfo, "file"),
      ...(resolved.agentInfo.toolNames === undefined ? {} : { toolNames: resolved.agentInfo.toolNames }),
      // モデル / Effort は会話の実効値を引き継ぐ (交代で勝手に変わらない)
      ...(session.model ? { model: { provider: session.model.provider, id: session.model.id } } : {}),
      ...(session.thinkingLevel ? { thinkingLevel: session.thinkingLevel as ThinkingLevel } : {}),
      cwd: record.workdir,
      uploadsDirRel: this.uploadsOf(record),
    });
    const next = created.session as PiSessionLike;
    // 差し替えの間に削除・別世代への差し替えが起きたら、作った SDK を捨てて何も変えない
    if (this.records.get(record.id) !== record || this.deleting.has(record.id)) {
      next.dispose?.();
      throw httpError(409, "会話の状態が変わったため操作できません。開き直してから、もう一度お試しください");
    }
    // 確定 (meta の rename) が成功してから record を差し替える。書き込み中の読み取りには旧スナップショットを見せる
    const failure = await this.recordWrites.writeMeta(record, {
      agentId: resolved.agentInfo.id,
      agent: resolved.agentInfo,
      promptSnapshot: resolved.promptSnapshot,
    });
    if (failure !== undefined) {
      next.dispose?.();
      throw httpError(500, `会話の保存に失敗しました: ${this.masker.mask(failure)}`);
    }
    // 削除の予約中は meta を書かずに成功扱いで戻る。削除が中断しても食い違わないよう、書けたかどうかで決める
    const skipped = record.writer !== undefined && record.meta.agent !== resolved.agentInfo;
    if (this.records.get(record.id) !== record || skipped) {
      next.dispose?.();
      throw httpError(409, "会話の状態が変わったため操作できません。開き直してから、もう一度お試しください");
    }
    record.session = next;
    this.adoptAgentSnapshot(record, resolved);
    session.dispose?.();
    this.applyModelDefinition(record, created.requestedThinkingLevel);
  }

  private adoptAgentSnapshot(
    record: SessionRecord,
    { agentInfo, promptSnapshot }: Pick<ReturnType<typeof resolveAgentSkills>, "agentInfo" | "promptSnapshot">,
  ): void {
    if (!keepsGithubPublish(record.agent, agentInfo)) delete record.githubGrant;
    record.agentId = agentInfo.id;
    record.agent = agentInfo;
    record.promptSnapshot = promptSnapshot;
    record.agentGeneration += 1;
  }

  /** 会話のエージェントの今の定義。同じ内容か、カタログから消えていれば undefined (今のスナップショットを保つ) */
  private newerAgentOf(
    current: Pick<SessionMeta, "agentId" | "agent" | "promptSnapshot">,
  ): ReturnType<typeof resolveAgentSkills> | undefined {
    if (!current.agentId || !this.catalog.getAgent(current.agentId)) return undefined;
    const resolved = resolveAgentSkills(this.catalog, current.agentId);
    const latest = { agent: resolved.agentInfo, promptSnapshot: resolved.promptSnapshot };
    return sameAgentSnapshot(current, latest) ? undefined : resolved;
  }

  syncModelDefinitions(): void {
    for (const record of this.records.values()) this.syncModelDefinitionWhenIdle(record);
  }

  /** 排他を解く経路は多く増えもするため、経路ごとに呼ばず、解けるまで見直す */
  private syncModelDefinitionWhenIdle(record: SessionRecord): void {
    if (this.closing || this.records.get(record.id) !== record) return;
    try {
      if (!this.newerModelOf(record)) return;
      if (!this.holdsModelDefinition(record)) {
        if (this.applyModelDefinition(record)) this.emitResync(record);
        return;
      }
    } catch {
      console.warn(`[u7agent] model definition sync failed: ${record.id}`);
      return;
    }
    if (this.modelSyncRetries.has(record)) return;
    this.modelSyncRetries.add(record);
    setTimeout(() => {
      this.modelSyncRetries.delete(record);
      this.syncModelDefinitionWhenIdle(record);
    }, MODEL_SYNC_RETRY_MS).unref?.();
  }

  private holdsModelDefinition(record: SessionRecord): boolean {
    const { id, session } = record;
    return (
      this.isBusy(record) ||
      session.isStreaming ||
      session.isIdle === false ||
      record.changingSettings ||
      record.resettingContext ||
      record.stopping ||
      // 終端の保存が済むまで、完了した送信は配信に「実行中」として残る
      record.injectedSends.size > 0 ||
      // 移動などの途中で保存すると、確定した meta を古い値で上書きする
      this.lifecycle.has(id) ||
      this.metaUpdates.has(id) ||
      this.pinUpdates.has(id) ||
      this.deleting.has(id) ||
      record.clearingHistory ||
      this.resetting
    );
  }

  /** BFF の直接登録では、SDK は読み込み済み session のモデルを引き直さない */
  private newerModelOf(record: SessionRecord) {
    const current = record.session.model;
    if (!current || !record.session.agent?.state) return undefined;
    const latest = this.pi?.registeredModel?.({ provider: current.provider, id: current.id });
    // SDK は呼ぶたびに別の object を返すため、参照では比べない
    return isDeepStrictEqual(latest, current) ? undefined : latest;
  }

  /** 戻り値は差し替えたか。配信は呼び出し側が、会話の状態が揃った所で行う */
  private applyModelDefinition(record: SessionRecord, wanted?: string): boolean {
    const latest = this.newerModelOf(record);
    const { session } = record;
    const state = session.agent?.state;
    if (!latest || !state) return false;
    const level = session.thinkingLevel;
    state.model = latest;
    // 新しい定義で扱えない段階は SDK が寄せる
    const next = wanted ?? level;
    if (next) session.setThinkingLevel(next, { persist: false });
    // SDK の追記はメモリ上だけで、送信が無ければ後続の保存も無い
    if (session.thinkingLevel !== level) void this.persist(record);
    return true;
  }

  /** resync は payload と同じ lastSeq を持つ (クライアントのカーソルになる) */
  emitResync(record: SessionRecord, reason?: ResyncReason): SessionPayload {
    // 新しいスナップショットが正になるため、保留中の thinking 末尾は配らない (次の delta で戻る)
    record.run?.cancelThinking?.();
    const payload = this.payload(record);
    payload.lastSeq = record.seq + 1;
    if (reason !== undefined) payload.resyncReason = reason;
    this.emit(record, "resync", payload);
    return payload;
  }

  list(spaceId?: string): SessionSummary[] {
    const shared = this.sharedPlacementIds();
    const live = [...this.records.values()].map((record) => this.summary(record, shared));
    const liveIds = new Set(this.records.keys());
    const persisted = [...this.descriptors.values()]
      .filter((meta) => !liveIds.has(meta.id))
      .map((meta) => this.summaryOfMeta(meta, shared));
    return [...live, ...persisted]
      .filter((item) => spaceId === undefined || item.spaceId === spaceId)
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  }

  /**
   * 会話データの持ち出し・全削除が使う一覧。SDK のセッションを開かず、live と未ロードを同じ形で返す。
   * 作業フォルダと添付の置き場 (root 相対) は、分岐した会話では持ち主の会話と同じ値になる。
   */
  conversationDataRows(): ConversationDataRow[] {
    const rows: ConversationDataRow[] = [];
    const seen = new Set<string>();
    for (const record of this.records.values()) {
      seen.add(record.id);
      const placement = this.placementOf(record.meta);
      rows.push({
        id: record.id,
        meta: record.meta,
        workdir: record.workdir || placement.workdir,
        uploads: placement.uploads,
        status: this.statusOf(record),
        cleanupPending: false,
      });
    }
    for (const meta of this.descriptors.values()) {
      if (seen.has(meta.id)) continue;
      rows.push({
        id: meta.id,
        meta,
        ...this.placementOf(meta),
        status: "idle",
        cleanupPending: meta.handoffCleanup === true || meta.historyCleanup === true,
      });
    }
    return rows;
  }

  /**
   * エクスポート用の読み取り。live は保存を待ってからファイルを読み、保存に失敗しているときはメモリ上の entry を使う
   * (ディスクが古いまま出さない)。未ロードは SDK を開かず、ファイルから読む。片付け待ちの旧履歴は読まない。
   */
  async exportSnapshot(id: string): Promise<ConversationExportSnapshot | undefined> {
    const storeDir = this.storeDir;
    const record = this.records.get(id);
    const meta = record?.meta ?? this.descriptors.get(id);
    if (!meta) return undefined;
    if (!record && (meta.handoffCleanup || meta.historyCleanup)) {
      return { meta, entries: [], historySuppressed: true, unsent: [] };
    }
    if (record) {
      await this.flush(record);
      if (record.persistError || !storeDir) {
        return { meta: record.meta, entries: entriesOf(record.session), unsent: [] };
      }
    }
    if (!storeDir) return { meta, entries: [], unsent: [] };
    const unsent = readSessionSends(storeDir, id).unsent;
    const { parsed } = await readSessionFile(storeDir, id);
    const current = this.records.get(id)?.meta ?? meta;
    if (parsed.kind === "damaged") return { meta: current, entries: [], damagedReason: parsed.reason, unsent };
    return { meta: current, entries: parsed.kind === "ok" ? parsed.entries : [], unsent };
  }

  statusOf(record: SessionRecord): RunStatus {
    // 圧縮中の排他は保存待ちも覆うため、キュー待ちより先に見る
    if (record.compacting) return "compacting";
    if (record.run?.status === "running" || record.session.isStreaming) return "running";
    if (record.queue.length > 0) return "queued";
    return record.run?.status || "idle";
  }

  isBusy(record: SessionRecord): boolean {
    const status = this.statusOf(record);
    return status === "running" || status === "queued" || status === "compacting" || record.rewinding;
  }

  /**
   * クリア / 移動 / 削除の後に残った record へ書き込まない。await を挟む route が古い参照を持っていると、
   * 消した履歴へ実行や保存を始めてしまうため、副作用の直前にもう一度確かめる。
   */
  private assertRecordLive(
    record: SessionRecord,
    { allowResetting = false, allowRewinding = false }: { allowResetting?: boolean; allowRewinding?: boolean } = {},
  ): void {
    if (this.closing) throw httpError(503, "サーバーを終了しています");
    this.assertNotResetting();
    if (this.records.get(record.id) !== record || record.clearingHistory || this.deleting.has(record.id)) {
      throw httpError(409, "会話の状態が変わったため操作できません。開き直してから、もう一度お試しください");
    }
    // スキル展開の待ちなど、リセットの予約より前に入った操作も、保存の確定を追い越さない
    if (record.resettingContext && !allowResetting) {
      throw httpError(409, "コンテキストをクリアしています。完了してから、もう一度お試しください");
    }
    if (record.rewinding && !allowRewinding) {
      throw httpError(409, "送信を送り直しています。完了してから、もう一度お試しください");
    }
  }

  /**
   * 最後の user メッセージを取り消し、同じ位置から新しい本文で実行する。
   * 旧枝は表示・履歴から消え、session.jsonl には残る。
   */
  async rewindAndPost(
    record: SessionRecord,
    replaceSendId: string,
    text: string,
    options: {
      titleSource?: string;
      source?: MessageSource;
      recognizedSkillCount?: number;
      expectAgentGeneration?: number;
    } = {},
  ): Promise<PostMessageResultInternal> {
    this.assertRecordLive(record);
    const manager = record.session.sessionManager;
    if (!manager?.branch || !manager.appendCustomEntry || !record.session.refreshContext) {
      throw httpError(501, "このランタイムは送信の取り消しに対応していません");
    }
    const operation = (async () => {
      for (const pending of [
        this.lifecycle.get(record.id),
        this.metaUpdates.get(record.id),
        this.pinUpdates.get(record.id),
      ]) {
        if (pending) await pending.catch(() => {});
      }
      return this.applyRewindAndPost(record, replaceSendId, text, options);
    })();
    const settled = operation.then(
      () => {},
      () => {},
    );
    this.lifecycle.set(record.id, settled);
    try {
      return await operation;
    } finally {
      if (this.lifecycle.get(record.id) === settled) this.lifecycle.delete(record.id);
    }
  }

  private async applyRewindAndPost(
    record: SessionRecord,
    replaceSendId: string,
    text: string,
    options: {
      titleSource?: string;
      source?: MessageSource;
      recognizedSkillCount?: number;
      expectAgentGeneration?: number;
    },
  ): Promise<PostMessageResultInternal> {
    this.assertRecordLive(record);
    const { session } = record;
    const awaiting = [...record.questions.values()].some((pending) => !pending.settled);
    if (
      this.isBusy(record) ||
      session.isStreaming ||
      session.isIdle === false ||
      record.changingSettings ||
      record.changingAgent ||
      record.stopping ||
      awaiting
    ) {
      throw httpError(409, "実行中・回答待ち・キュー待ち・圧縮中・設定変更中・停止処理中は送り直せません");
    }
    if (record.meta.handoffCleanup) throw httpError(409, HANDOFF_CLEANUP_PENDING_MESSAGE);
    if (record.meta.historyCleanup) throw httpError(409, HISTORY_CLEANUP_PENDING_MESSAGE);
    const target = this.lastUserEntryOf(session);
    const rawSend = target === undefined ? undefined : (target as Record<string, unknown>)[SEND_ID_FIELD];
    const targetMessage = target?.message as object | null | undefined;
    const send =
      target === undefined
        ? undefined
        : (record.entrySends.get(String(target.id))?.sendId ??
          (targetMessage ? record.userMessageSends.get(targetMessage)?.sendId : undefined) ??
          (typeof rawSend === "string" ? rawSend : undefined));
    if (target === undefined || send !== replaceSendId) {
      throw httpError(
        409,
        "送り直せるのは最後の送信だけです。会話が進んだ場合は開き直してから、もう一度お試しください",
      );
    }
    const manager = session.sessionManager;
    if (!manager?.branch || !manager.appendCustomEntry || !session.refreshContext) {
      throw httpError(501, "このランタイムは送信の取り消しに対応していません");
    }
    const parentId = typeof target.parentId === "string" && target.parentId !== "" ? target.parentId : undefined;
    const previousLeafId = manager.getLeafId?.() ?? null;
    const previousMeta = record.meta;
    record.rewinding = true;
    try {
      let markerId: string | undefined;
      let reverted = false;
      const change: PersistChange = {
        apply: () => {
          if (parentId === undefined) manager.resetLeaf?.();
          else manager.branch?.(parentId);
          markerId = manager.appendCustomEntry?.(MESSAGE_REWIND_CUSTOM_TYPE, {
            sendId: replaceSendId,
            fromId: previousLeafId,
            at: Date.now(),
          });
          record.meta = { ...record.meta, historyGeneration: randomBytes(4).toString("hex") };
          session.refreshContext?.();
        },
        revert: () => {
          if (markerId === undefined) return;
          reverted = discardAppendedEntry(manager, markerId, previousLeafId);
          if (!reverted) return;
          record.meta = previousMeta;
          session.refreshContext?.();
        },
      };
      const failure = await this.persist(record, { change });
      if (markerId === undefined) {
        // 永続化の無い会話はメモリだけに適用する
        this.assertRecordLive(record, { allowRewinding: true });
        change.apply();
      } else if (failure !== undefined) {
        this.emitResync(record);
        if (reverted) await this.persist(record);
        throw httpError(500, `会話の保存に失敗しました: ${this.masker.mask(failure)}`);
      }
      this.emitResync(record);
      // 置換の送信だけは、rewinding を解いてから同じ tick で開始する
      record.rewinding = false;
      try {
        return this.postMessage(record, text, options);
      } catch (error) {
        record.rewinding = true;
        change.revert();
        session.refreshContext?.();
        // marker は既に JSONL に載っている。revert できたら JSONL も書き直して外す
        await this.persist(record, { jsonl: reverted });
        this.emitResync(record);
        throw error;
      } finally {
        record.rewinding = false;
      }
    } finally {
      record.rewinding = false;
    }
  }

  /** 現在のブランチの最後の user entry。送信IDの照合は呼び出し側が行う */
  private lastUserEntryOf(session: PiSessionLike): PiSessionEntryLike | undefined {
    const branch = branchEntriesOf(session);
    for (let index = branch.length - 1; index >= 0; index -= 1) {
      const entry = branch[index];
      if (entry.type !== "message") continue;
      const message = entry.message as { role?: unknown } | null | undefined;
      if (message?.role === "user") return entry;
    }
    return undefined;
  }

  /**
   * 実行中なら配送キューへ積み、それ以外は即座にランを開始する (`sendId` は再送時の受理 ID 引き継ぎ)。
   * `titleSource` は省略時 text。定型文結合前・`/skill:` 展開前の入力からタイトルを作るために渡す。
   */
  postMessage(
    record: SessionRecord,
    text: string,
    options: {
      titleSource?: string;
      sendId?: string;
      source?: MessageSource;
      /** 送信本文の先頭で実際に展開できたスキル数。タイトルから外す参照の数 */
      recognizedSkillCount?: number;
      /** `/skill:` の展開前に読んだ世代。展開中に交代していたら受理しない */
      expectAgentGeneration?: number;
    } = {},
  ): PostMessageResultInternal {
    this.assertRecordLive(record);
    if (options.expectAgentGeneration !== undefined && options.expectAgentGeneration !== record.agentGeneration) {
      throw httpError(409, "エージェントが交代されたため送信できません。もう一度送信してください");
    }
    // 設定変更・交代・停止処理中の送信は 409 (BFF のルートでも同じ扱い)
    if (record.changingAgent) {
      throw httpError(409, "エージェントを交代しています。完了してから送信してください");
    }
    if (record.changingSettings) {
      throw httpError(409, "Session settings are being changed");
    }
    if (record.stopping) {
      throw httpError(409, "Session is stopping");
    }
    // 圧縮中も送信はキューへ積む (排他の正は BFF の flag。SDK は保存待ちの間 idle に見える)
    const runActive = this.runInProgress(record) || record.compacting;
    // 終端で回収した入力が配送に残っている間も、新しい送信が先に始まらないよう待機へ積む
    const waiting = runActive || record.queue.length > 0;
    if (waiting && record.queue.length >= MAX_QUEUE_DEPTH) {
      throw httpError(429, `Message queue is full (max ${MAX_QUEUE_DEPTH})`);
    }
    const awaitingNewRequest = record.meta.titleRequestStale === true;
    if (!record.title || awaitingNewRequest) {
      // 依頼本文 (定型プロンプトの結合前・スキル参照の展開前) から展開できたスキル参照だけを外す。
      // 秘密値はタイトルにも AI 要約の入力にも残さないよう、ここで 1 回だけマスクする
      const request = this.masker.mask(
        titleRequestOf(stripAttachedFiles(options.titleSource ?? text), {
          recognizedSkillCount: options.recognizedSkillCount ?? 0,
        }),
      );
      // 添付だけの送信 (本文が空) は材料にならない。空を採ると、保存で消えた後に旧タイトルが材料へ戻る
      if (!(awaitingNewRequest && request === "")) {
        record.titleRequest = request;
        record.meta.titleRequest = truncate(request, TITLE_REQUEST_MAX);
        // リセット後に材料だけを採り直すときは、表示中のタイトルを仮タイトルへ戻さない
        if (!record.title) {
          record.title = normalizeTitleText(request);
          record.titleOrigin = "auto";
        }
        delete record.meta.titleRequestStale;
      }
    }
    record.lastUsedAt = Date.now();
    // 送信IDはキュー受付 / 即時開始のどちらでも先に振る。エントリ保存前に落ちた送信を「未送信」として
    // 残す記録にも同じ id を使うため、startRun に渡す前にここで確定させる
    const sendId = options.sendId ?? randomBytes(8).toString("hex");
    const { source } = options;

    if (waiting) {
      this.rememberUnsent(record, { sendId, source, text });
      // 再送で前回の実行への割当が残っていても、待機に戻した時点で外す (次の実行で割り当て直す)
      const pending = record.unsentSends.find((item) => item.sendId === sendId);
      if (pending?.runId !== undefined) {
        delete pending.runId;
        record.sendsDirty = true;
        this.recordWrites.writeSends(record);
      }
      const entry: QueuedSend = { sendId, ...(source === undefined ? {} : { source }), text, at: Date.now() };
      record.queue.push(entry);
      // 実行が無くても古い配送待ちが残っていれば、新規送信が追い越さないよう先頭から開始する
      if (!runActive) this.pump(record);
      // 待機の順位と件数は BFF と SDK の未注入分を合わせて数える (SDK へ渡した分も queue に残る)
      this.emit(record, "queued", {
        position: record.queue.findIndex((item) => item.sendId === sendId) + 1,
        queueDepth: record.queue.length,
        sendId,
        ...maskedSource(source, this.masker),
        prompt: this.masker.mask(text),
      });
      // 実行中の最初の user が注入済みなら、そのまま steering として SDK へ渡す
      this.deliverSteering(record);
      return { queued: true, queueDepth: record.queue.length, sendId, ...this.consumeHandoff(record) };
    }

    // 実行IDは開始前に振り、受理記録へ一緒に書く (未送信の記録を 2 回書かない)
    const runId = randomBytes(8).toString("hex");
    this.rememberUnsent(record, { sendId, runId, source, text });
    const run = this.startRun(record, text, sendId, { runId, source });
    return { queued: false, queueDepth: 0, sendId, runId: run.id, ...this.consumeHandoff(record) };
  }

  /**
   * 未送信の再送。保存済みの生本文を同じ送信 ID で実行し直す (user entry 保存時に `syncSendMap` が削除)。
   * 待機 / 実行 / 注入済みなら重ねず、既に保存済み・破棄済みなら undefined を返す。
   */
  resend(record: SessionRecord, sendId: string): PostMessageResultInternal | undefined {
    const send = record.unsentSends.find((item) => item.sendId === sendId);
    if (!send) return undefined;
    if (this.isSendActive(record, sendId)) {
      // 二重の再送は重ねない。状態は既に配られているので resync も足さない
      const queued = record.queue.find((item) => item.sendId === sendId);
      const runId =
        queued?.runId ??
        (record.run?.initialSendId === sendId ? record.run.id : undefined) ??
        record.unsentSends.find((item) => item.sendId === sendId)?.runId;
      return {
        queued: queued !== undefined,
        queueDepth: record.queue.length,
        sendId,
        ...(runId === undefined ? {} : { runId }),
      };
    }
    const result = this.postMessage(record, send.text, { sendId, source: send.source });
    // 別タブの未送信表示を更新する。即時開始の run_start は run id を配るが、キュー受付の `queued` は配らない
    this.emitResync(record);
    return result;
  }

  /**
   * 未送信の破棄 (`"missing"` = 記録なし、`"running"` = 配送中 / 実行中 / 注入済みで削除不可)。
   * 別タブの未送信バブルを消すため resync を配る。
   */
  discardUnsent(record: SessionRecord, sendId: string): "ok" | "missing" | "running" {
    this.assertRecordLive(record);
    const index = record.unsentSends.findIndex((item) => item.sendId === sendId);
    if (index === -1) return "missing";
    if (this.isSendActive(record, sendId)) return "running";
    record.unsentSends.splice(index, 1);
    record.sendsDirty = true;
    this.recordWrites.writeSends(record);
    this.emitResync(record);
    return "ok";
  }

  /**
   * 待機中 1 件だけを配送から外して未送信へ戻す (実行中ターン・他入力は維持)。記録不能構成では事後条件を満たせず触らない。
   * SDK 配送分は一括ドレインしか無いため `taken` 判定〜`clearQueue()` を同期で行い、残りは後で渡し直す (取出済なら `"running"`)。
   */
  async cancelQueued(record: SessionRecord, sendId: string): Promise<"ok" | "running" | "unstorable" | "missing"> {
    this.assertRecordLive(record);
    const index = record.queue.findIndex((item) => item.sendId === sendId);
    if (index === -1) return this.isSendActive(record, sendId) ? "running" : "missing";
    if (!record.writer || !this.storeDir) return "unstorable";
    // 取消は直列化する (並行取消で `clearQueue()` が他の対象まで消さないように)。開始時点で
    // 新規配送と pump を止め、実際の処理は直前の取消の後ろへ積む
    record.cancelling += 1;
    const task = (record.cancelTask ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        try {
          return await this.cancelQueuedEntry(record, sendId);
        } finally {
          record.cancelling -= 1;
          if (record.cancelling === 0) {
            // 取消中に届いた待機を渡し直し、実行が無ければ次の実行を予約する
            this.deliverSteering(record);
            if (record.queue.length > 0 && !this.runInProgress(record)) {
              setTimeout(() => this.pump(record), QUEUE_DELAY_MS).unref?.();
            }
          }
        }
      });
    record.cancelTask = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  /** 取消 1 件分。受付チェーンの完了を待ってから、実キューと BFF の待機を揃えて外す */
  private async cancelQueuedEntry(record: SessionRecord, sendId: string): Promise<"ok" | "running" | "missing"> {
    // SDK の受付処理が進行中なら、その完了を待ってから実キューと taken の状態を判定する
    await record.steerTask?.catch(() => {});
    // 取消と注入の競合で状態が変わっていないか、await の後にもう一度引く
    const current = record.queue.find((item) => item.sendId === sendId);
    if (current === undefined) return this.isSendActive(record, sendId) ? "running" : "missing";
    if (current.handedOff === true) {
      if (batchesSteering(record)) {
        // 実キューは一括でしか捨てられない。taken の判定から clearQueue までに await を挟むと、
        // 取り消せないものを取り消せたと返すため、ここは同期で閉じる
        const taken = takenSendIdsOf(record);
        if (taken.has(current.sendId)) return "running";
        if (current.steered === true) {
          record.session.clearQueue?.();
          // 実キューに残っていた分だけを BFF の配送へ戻し、以降で渡し直す。ドレイン済み (taken) は
          // SDK がこれから注入するため、渡し直すと二重注入になる
          for (const entry of record.queue) {
            if (entry.handedOff === true && entry.steered === true && !taken.has(entry.sendId)) {
              this.releaseSteering(record, entry);
            }
          }
        }
      } else if (sdkQueueLength(record) === 0) {
        // 渡した 1 件が実キューに残っていなければ SDK が取り出している (注入前でも取消は 409)
        return "running";
      } else {
        record.session.clearQueue?.();
      }
    }
    this.detachQueued(record, current);
    // 取り消した分の順位と件数を別タブへ揃える
    this.emitResync(record);
    return "ok";
  }

  /**
   * 引き継ぎ後の初回受理で消費済みにして meta へ即時保存し resync を配る (未送信の破棄でも保存失敗でも戻さない)。
   * 進行中の保存は後続の受理も共有して待ち、失敗したら次の受理で保存だけをやり直す (未保存のまま 202 を返さない)。
   */
  private consumeHandoff(record: SessionRecord): { handoffSaving?: Promise<string | undefined> } {
    const handoff = record.meta.handoff;
    if (!handoff) return {};
    const last = this.handoffSaves.get(record);
    // 同じ印の保存が進行中、または成功済み。後続も同じ Promise を待つ (失敗した印はやり直す)
    if (last?.operationId === handoff.operationId && !last.failed) return { handoffSaving: last.saving };
    // ディスクに載っている印 (読み込み直した記録 / 別の引き継ぎの記録) は書き直さない
    if (handoff.consumed && last?.operationId !== handoff.operationId) return {};
    return { handoffSaving: this.saveHandoffConsumed(record, handoff.operationId) };
  }

  /** 消費済み印の保存 1 回分。失敗は記録に印を付け、次の受理にやり直させる */
  private saveHandoffConsumed(record: SessionRecord, operationId: string): Promise<string | undefined> {
    const handoff = record.meta.handoff;
    if (handoff && !handoff.consumed) {
      record.meta = { ...record.meta, handoff: { ...handoff, consumed: true } };
      this.descriptors.set(record.id, record.meta);
      this.emitResync(record);
    }
    const entry = { operationId, failed: false, saving: Promise.resolve<string | undefined>(undefined) };
    entry.saving = this.persist(record, { jsonl: false }).then((failure) => {
      entry.failed = failure !== undefined;
      return failure;
    });
    this.handoffSaves.set(record, entry);
    return entry.saving;
  }

  /** 実行が継続中か (開始送信の準備中と、終端処理が済む前の SDK idle も含む) */
  private runInProgress(record: SessionRecord): boolean {
    return record.run?.status === "running" || record.session.isStreaming;
  }

  /** その送信がまだ配送中 / 実行中 / 注入済みか。終了して未保存の送信は再送 / 破棄を妨げない */
  private isSendActive(record: SessionRecord, sendId: string): boolean {
    if (record.queue.some((item) => item.sendId === sendId)) return true;
    if (record.injectedSends.has(sendId)) return true;
    return record.run?.initialSendId === sendId && record.run.status === "running";
  }

  /**
   * SDK へ渡した待機の先頭。一括ドレインを持たない SDK では、実キューから取り出されたかを
   * この 1 件だけで見る
   */
  private steeringOf(record: SessionRecord): QueuedSend | undefined {
    return record.queue.find((item) => item.handedOff === true);
  }

  /**
   * その run へ今 steering を渡せるか。終端処理・取消・停止中の窓を取りこぼさないよう、
   * 実行の同一性と実キューへ積める状態 (streaming か isIdle でない) を毎段で見直す
   */
  private canDeliverSteering(record: SessionRecord, run: RunState): boolean {
    if (record.run !== run || run.status !== "running") return false;
    if (record.stopping || record.cancelling > 0 || record.compacting) return false;
    return record.session.isIdle === false || record.session.isStreaming;
  }

  /** 送信の実行への所属を控える (注入で確定した時点と、開始送信の即時開始で使う) */
  private assignSendRun(record: SessionRecord, sendId: string, runId: string): void {
    const send = record.unsentSends.find((item) => item.sendId === sendId);
    if (send && send.runId !== runId) {
      send.runId = runId;
      record.sendsDirty = true;
      this.recordWrites.writeSends(record);
    }
    const queued = record.queue.find((item) => item.sendId === sendId);
    if (queued) queued.runId = runId;
  }

  /**
   * BFF の待機から外し、未送信として残す (次の実行へは自動で再投入しない)。実行への割当も外す。
   * 保存は呼び出し側がまとめて 1 回行う
   */
  private detachQueued(record: SessionRecord, entry: QueuedSend): void {
    const position = record.queue.indexOf(entry);
    if (position !== -1) record.queue.splice(position, 1);
    delete entry.handedOff;
    delete entry.steered;
    delete entry.runId;
    const send = record.unsentSends.find((item) => item.sendId === entry.sendId);
    if (send) {
      delete send.runId;
      record.sendsDirty = true;
    }
  }

  /** 配送対象から外して BFF の待機へ戻し、次の実行の開始送信として渡し直す */
  private releaseSteering(record: SessionRecord, entry: QueuedSend): void {
    if (entry.handedOff !== true && entry.steered !== true) return;
    delete entry.handedOff;
    delete entry.steered;
    delete entry.runId;
    const send = record.unsentSends.find((item) => item.sendId === entry.sendId);
    if (send && !record.injectedSends.has(send.sendId)) {
      delete send.runId;
      record.sendsDirty = true;
    }
  }

  /**
   * 追加入力を SDK steering へ渡す (`"all"` はまとめて渡し、idle 中は置き去りになるため実行中のみ)。
   * `steer()` は入力ハンドラを await して積むため直列チェーンに載せ、各段の直前で運行と待機を再確認する。
   */
  private deliverSteering(record: SessionRecord): void {
    if (record.stopping || record.compacting || record.cancelling > 0) return;
    const run = record.run;
    if (!run || run.status !== "running" || !run.initialInjected) return;
    if (!record.session.steer) return;
    // SDK の idle 判定だけでは終端処理中の窓を取りこぼすため、BFF の実行状態と併せて見る
    if (record.session.isIdle !== false && !record.session.isStreaming) return;
    if (batchesSteering(record)) {
      // `"all"` は先頭が注入されるのを待たず、未配送の待機を先頭からまとめてチェーンへ載せる
      const pending = record.queue.filter((item) => item.handedOff !== true);
      if (pending.length === 0) return;
      for (const entry of pending) entry.handedOff = true;
      this.enqueueSteering(record, run, pending);
      this.emitResync(record);
      return;
    }
    // 一括ドレインを持たない SDK は 1 件ずつ渡す (注入を観測するまで次を渡さない)
    if (this.steeringOf(record) !== undefined) return;
    const entry = record.queue.find((item) => item.handedOff !== true);
    if (!entry) return;
    entry.handedOff = true;
    this.enqueueSteering(record, run, [entry]);
    this.emitResync(record);
  }

  /** steering の受付チェーン 1 組分。解決で `steered`、渡せない分は配送から外す */
  private enqueueSteering(record: SessionRecord, run: RunState, entries: QueuedSend[]): void {
    const steer = record.session.steer?.bind(record.session);
    if (!steer) return;
    const task = (record.steerTask ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        let changed = false;
        for (let index = 0; index < entries.length; index += 1) {
          const entry = entries[index];
          const alive = record.queue.includes(entry) && entry.handedOff === true;
          if (!alive || !this.canDeliverSteering(record, run)) {
            // 取消・終端・停止で渡せなくなった分は配送から外し、後続も打ち切る
            for (const remaining of entries.slice(index)) this.releaseSteering(record, remaining);
            changed = true;
            break;
          }
          let outcome: "queued" | "handled";
          try {
            outcome = await steer(entry.text);
          } catch (error) {
            // 受付できなかった 1 件だけを配送から外し、未送信として残す (自動で入れ直さない)
            this.detachQueued(record, entry);
            record.sendsError = messageFor(error);
            console.warn(`[u7agent] 追加入力をSDKへ渡せませんでした (${record.id}): ${record.sendsError}`);
            changed = true;
            continue;
          }
          if (outcome === "handled") {
            // 実キューに入っていない分は次の実行へ再投入しない (先頭に残して次の注入とずらさない)
            this.detachQueued(record, entry);
            changed = true;
            continue;
          }
          entry.steered = true;
          changed = true;
        }
        if (!changed || this.records.get(record.id) !== record) return;
        this.recordWrites.writeSends(record);
        // 受付ごとではなくチェーン完了後に 1 回だけ配る (N 件の受理で payload を N 回配らない)
        this.emitResync(record);
      })
      .finally(() => {
        if (record.steerTask === task) delete record.steerTask;
      });
    record.steerTask = task;
  }

  /**
   * この引数の `request_network_access` が承認カードを出すか。ライブ配信とツール本体が同じ判定を通る
   * (どちらかだけ別の条件にすると、カードを出さなかった要求が片側にだけ残る)
   */
  showsNetworkAccessCard(sessionId: string, args: unknown): boolean {
    return (
      networkAccessOutcome({
        mode: this.networkModeOf(sessionId),
        sessionId,
        host: deriveNetworkAccessQuestions(args)?.[0]?.host,
        approved: this.networkAccess.isApproved(sessionId),
        isDenied: (id, host) => this.networkAccess.isDenied(id, host, this.inputGeneration(id)),
      }).kind === "ask"
    );
  }

  /** 会話の実効モード。会話を引けないときは環境の値のまま (自動とみなさない) */
  private networkModeOf(sessionId: string | undefined): NetworkAccessMode {
    return effectiveNetworkMode(sessionId === undefined ? undefined : this.records.get(sessionId)?.networkApproval);
  }

  /** 拒否の抑止を解く世代 (user メッセージの注入回数)。record より長く持ち、削除で捨てる */
  inputGeneration(sessionId: string): number {
    return this.inputGenerations.get(sessionId) ?? 0;
  }

  /**
   * user 注入を観測し送信 ID と実行 ID を対応付ける (開始送信の次は `handedOff` 先頭で、本文一致に依存せず対応)。
   * 取出印は実キュー件数から導出する。保存待ちにせず resync を配り、次の assistant delta より先に新しい user を見せる。
   */
  private noteUserInjected(record: SessionRecord, run: RunState, message: object): void {
    // 拒否の抑止を解く世代。対応の取れない user でも「モデルへ入った新しい入力」なので数える
    this.inputGenerations.set(record.id, this.inputGeneration(record.id) + 1);
    if (!run.initialInjected) {
      run.initialInjected = true;
      record.userMessageSends.set(message, {
        sendId: run.initialSendId,
        runId: run.id,
        ...(run.initialSource === undefined ? {} : { source: run.initialSource }),
      });
      record.injectedSends.add(run.initialSendId);
      this.assignSendRun(record, run.initialSendId, run.id);
    } else {
      const steering = this.steeringOf(record);
      // 対応の取れない user (拡張など) に送信IDを捏造しない
      if (steering === undefined) return;
      record.userMessageSends.set(message, {
        sendId: steering.sendId,
        runId: run.id,
        ...(steering.source === undefined ? {} : { source: steering.source }),
      });
      record.injectedSends.add(steering.sendId);
      this.assignSendRun(record, steering.sendId, run.id);
      delete steering.handedOff;
      delete steering.steered;
      const position = record.queue.indexOf(steering);
      if (position !== -1) record.queue.splice(position, 1);
      record.sendsDirty = true;
      this.recordWrites.writeSends(record);
    }
    queueMicrotask(() => {
      if (this.records.get(record.id) !== record) return;
      this.emitResync(record);
    });
    // 注入中に届いた待機は、改めて次の判断へ渡す
    this.deliverSteering(record);
  }

  /**
   * 終端で未注入の steering を回収する。遅い受付や取消が終端後に SDK の実キューへ残らないよう、
   * 受付チェーンと取消チェーンの完了を待ってから実キューを見る。
   */
  private async recoverSteeringAtFinish(record: SessionRecord): Promise<void> {
    await record.steerTask?.catch(() => {});
    if (record.cancelTask !== undefined) await record.cancelTask.catch(() => {});
    if (batchesSteering(record)) {
      const handed = record.queue.filter((item) => item.handedOff === true);
      if (handed.length === 0) return;
      // taken は clearQueue の前に確定する (後に評価すると全件 taken になる)
      const taken = takenSendIdsOf(record);
      if (sdkQueueLength(record) > 0) record.session.clearQueue?.();
      for (const entry of handed) {
        if (taken.has(entry.sendId)) {
          // ドレイン済みで注入されなかった分は配送対象から外して未送信に残す (run id は外さない)
          const position = record.queue.indexOf(entry);
          if (position !== -1) record.queue.splice(position, 1);
          delete entry.handedOff;
          delete entry.steered;
        } else {
          // 実キューに残っていた分は BFF の配送へ戻し、次の実行の開始送信にする
          this.releaseSteering(record, entry);
        }
      }
      this.recordWrites.writeSends(record);
      this.emitResync(record);
      return;
    }
    const entry = this.steeringOf(record);
    if (!entry) return;
    if (sdkQueueLength(record) > 0) {
      record.session.clearQueue?.();
      this.releaseSteering(record, entry);
    } else {
      // 取り出された入力はドレイン済みなので、配送対象から外して未送信に残す
      const position = record.queue.indexOf(entry);
      if (position !== -1) record.queue.splice(position, 1);
      delete entry.handedOff;
      delete entry.steered;
    }
    this.recordWrites.writeSends(record);
    this.emitResync(record);
  }

  /** 受理した送信を「未送信」として控える (同じ送信IDの再送では重ねない) */
  private rememberUnsent(record: SessionRecord, send: Omit<UnsentSend, "at">): void {
    // 永続化なしは再起動を跨がないため記録を持たない (未開始のキュー破棄は queue_cleared の
    // sendIds がクライアントへ直接伝える)
    if (!record.writer || !this.storeDir) return;
    const { sendId, runId, source, text } = send;
    if (record.unsentSends.some((item) => item.sendId === sendId)) return;
    record.unsentSends.push({
      sendId,
      ...(runId === undefined ? {} : { runId }),
      ...(source === undefined ? {} : { source }),
      text,
      at: Date.now(),
    });
    record.sendsDirty = true;
    this.recordWrites.writeSends(record);
  }

  /**
   * 実行中ランを中断し未配信入力を未送信へ回収する (停止後は自動配送せず手動の再送 / 破棄に任せる)。
   * 新規送信を先に止め、steer 受付と取消の完了待ち後に実キューを捨て、abort 完了後に積み残しを再確認する。
   */
  async stop(record: SessionRecord): Promise<{ ok: true; status: RunStatus }> {
    this.assertRecordLive(record);
    record.lastUsedAt = Date.now();
    record.stopping = true;
    try {
      // 受付処理中の steering と取消を取りこぼさない (この完了後にもう一度実キューを見る)。
      // 取消が無い通常の停止で余分な待ちを挟まないよう、進行中の取消があるときだけ待つ
      await record.steerTask?.catch(() => {});
      if (record.cancelTask !== undefined) await record.cancelTask.catch(() => {});
      record.session.clearQueue?.();
      const cleared = this.collectQueued(record);
      if (cleared.length > 0) {
        // 破棄した送信は「未送信」として見せる (実行されないまま黙って消さない)
        this.emit(record, "queue_cleared", { sendIds: cleared.map((item) => item.sendId) });
      }
      // 先に task を持ち、abort の後にその settle を待つ (abort は SDK の待機で、保存待ちは覆わない)。
      // SDK の abort() は abortCompaction() も呼ぶため、圧縮中もこれ 1 つで巻き戻せる
      const compaction = record.compactionTask;
      // 承認は run の実行状態に依らず停止で未承認へ戻す (何も走っていないときの停止も同じ意図)
      const approvalChanged = this.networkAccess.isApproved(record.id);
      this.networkAccess.revoke(record.id);
      if (record.run?.status === "running" || record.session.isStreaming || record.compacting) {
        // 待機中は aborted の assistant が投影に残らず stopReason では判定できないため、要求を控えておく
        if (record.run?.status === "running") record.run.stopRequested = true;
        // 回答待ちは abort シグナルでも取り消されるが、signal が届かない実装でも止まるように先に reject する
        this.cancelQuestions(record);
        await record.session.abort().catch(() => {});
      }
      // entry を append 済み (保存待ち) の段階では圧縮を巻き戻せない。成功と保存結果を正とする
      await compaction?.catch(() => {});
      // abort の完了までに積まれた分を回収する (回収し忘れた入力を次回の実行へ残さない)
      record.session.clearQueue?.();
      const stragglers = this.collectQueued(record);
      if (stragglers.length > 0) this.emit(record, "queue_cleared", { sendIds: stragglers.map((item) => item.sendId) });
      // 未注入の控えは旧実行への割当を外し、未送信として保存する
      let released = false;
      for (const send of record.unsentSends) {
        if (record.injectedSends.has(send.sendId) || send.runId === undefined) continue;
        delete send.runId;
        released = true;
      }
      if (released) record.sendsDirty = true;
      this.recordWrites.writeSends(record);
      // 回収で待機や未送信の割当が変わったときだけ、購読者の表示を揃える。承認を失効したときも
      // payload の networkAccess を配り直す (押したカードを許可済みのままにしない)
      if (cleared.length + stragglers.length > 0 || released || approvalChanged) this.emitResync(record);
      return { ok: true, status: this.statusOf(record) };
    } finally {
      record.stopping = false;
    }
  }

  /** 配送キューを取り出し、未注入の控えから実行への割当を外す (停止・回収で共通) */
  private collectQueued(record: SessionRecord): QueuedSend[] {
    const cleared = record.queue.splice(0, record.queue.length);
    for (const entry of cleared) {
      delete entry.handedOff;
      delete entry.steered;
      const send = record.unsentSends.find((item) => item.sendId === entry.sendId);
      if (send && !record.injectedSends.has(send.sendId)) delete send.runId;
    }
    if (cleared.length > 0) {
      record.sendsDirty = true;
      this.recordWrites.writeSends(record);
    }
    return cleared;
  }

  /**
   * ask_user ツールの実体。待機の所有は record (SessionStore) 側に置き、ツールは回答を await する。
   * 定義側が束縛した会話 id で record を引き、見つからなければツールをエラー結果へ落とす。
   */
  askUserHost(): AskUserHost {
    return {
      ask: (sessionId, toolCallId, questions, signal) => {
        const record = this.records.get(sessionId);
        if (!record) return Promise.reject(new Error(`Session not found: ${sessionId}`));
        return this.askQuestion(record, toolCallId, questions, signal);
      },
    };
  }

  /** `update_plan` の実体。計画は会話の履歴から導出し、record には重ねて持たない */
  planHost(): PlanHost {
    return {
      activeRunId: (sessionId) => {
        const run = this.records.get(sessionId)?.run;
        return run?.status === "running" ? run.id : undefined;
      },
      latestPlan: (sessionId) => {
        const record = this.records.get(sessionId);
        return record && latestPlanOf(record);
      },
    };
  }

  /**
   * egress ポリシーの実体。モードは env から毎回読み (既定 `allow`)、承認はこのストアのメモリに置く。
   * 承認の key は SDK のセッション id なので、investigate の子は親と別の id を持ち承認を継承しない。
   */
  networkAccessHost(): NetworkAccessHost {
    return {
      allows: (sessionId, ownerSessionId) =>
        this.networkAccess.allows(sessionId, this.networkModeOf(ownerSessionId ?? sessionId)),
      mode: (sessionId) => this.networkModeOf(sessionId),
      isApproved: (sessionId) => this.networkAccess.isApproved(sessionId),
      isDenied: (sessionId, host) => {
        // record を引けないときは抑止しない。拒否の記録は record と同じ寿命でしか意味を持たず、
        // この後 ask が Session not found で断る
        return this.networkAccess.isDenied(sessionId, host, this.inputGeneration(sessionId));
      },
      ask: (sessionId, toolCallId, questions, signal) => {
        const record = this.records.get(sessionId);
        if (!record) return Promise.reject(new Error(`Session not found: ${sessionId}`));
        return this.askQuestion(record, toolCallId, questions, signal, "network_access");
      },
    };
  }

  /**
   * 拒否済み承認カードからモデルを介さず許可する救済経路 (docs/sandbox.md)。
   * 承認は会話単位で 443 全体が開き、拒否記録は押したカードのホスト分だけ消す。
   */
  approveDeniedNetworkAccess(
    record: SessionRecord,
    rawHost: string,
  ): { status: "ok"; host: string; mode: NetworkAccessMode } | { status: "invalid-host" } | { status: "disabled" } {
    const host = normalizeNetworkAccessHost(rawHost);
    if (host === "") return { status: "invalid-host" };
    const mode = networkAccessMode();
    if (mode === "deny") return { status: "disabled" };
    record.lastUsedAt = Date.now();
    this.networkAccess.approve(record.id);
    this.networkAccess.clearDenial(record.id, host);
    // 承認の状態は payload に載る。別タブと、押したカード自身の表示を揃える
    if (mode === "ask") this.emitResync(record);
    return { status: "ok", host, mode };
  }

  /**
   * investigate ツールの実体。親 (cwd と現在のモデル) をここで解決して runner へ渡す。
   * 子の掃除は親 run の signal に寄せるため、専用のフックは持たない。
   */
  investigateHost(): InvestigateHost {
    return {
      investigate: (request) => {
        const record = this.records.get(request.sessionId);
        if (!record) return Promise.reject(new Error(`Session not found: ${request.sessionId}`));
        return this.investigator.investigate({
          sessionId: record.id,
          cwd: record.workdir,
          // 親のツール許可リスト。子はこれを読み取り専用の集合との積で使う
          ...(record.agent.toolNames === undefined ? {} : { toolNames: [...record.agent.toolNames] }),
          ...(record.session.model
            ? { model: { provider: record.session.model.provider, id: record.session.model.id } }
            : {}),
          prompt: request.prompt,
          signal: request.signal,
          ...(request.onProgress ? { onProgress: request.onProgress } : {}),
        });
      },
    };
  }

  /**
   * 回答待ちを登録する。回答・abort シグナル・取り消しのどれか 1 つで settle し、二重 settle では
   * 何もしない (settle 済みの promise へ後から reject を送らない)。abort は signal を正とする。
   */
  askQuestion(
    record: SessionRecord,
    toolCallId: string,
    questions: AskUserQuestion[],
    signal: AbortSignal | undefined,
    kind: PendingQuestionKind = "ask_user",
    extra: Pick<PendingQuestion, "publishSource" | "github"> = {},
  ): Promise<AskUserAnswer[]> {
    return new Promise<AskUserAnswer[]>((resolve, reject) => {
      const pending: PendingQuestion = {
        questions: [...questions],
        kind,
        ...extra,
        createdAt: Date.now(),
        resolve,
        reject,
        settled: false,
        detach: () => signal?.removeEventListener("abort", onAbort),
      };
      // abort された質問は tombstone を残さない (回答済みではなく、回答不可能になったため)
      const onAbort = (): void => {
        record.questions.delete(toolCallId);
        settleQuestion(pending, () => reject(new Error("ask_user was aborted")));
      };
      // 未 settle の待機が 0 -> 1 になる瞬間だけ通知する (settle 済みの tombstone は数えない)
      const opensWaiting = ![...record.questions.values()].some((other) => !other.settled);
      record.questions.set(toolCallId, pending);
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      if (opensWaiting) this.notifyQuestion(record, questions, kind);
    });
  }

  /**
   * 回答を 1 回だけ受け付ける。settle 済みの entry は tombstone として残すため、2 回目は「回答済み」、
   * 未知の id は「不明」を返す (2 タブで同時に回答しても片方だけが成立する)。
   */
  answerQuestion(
    record: SessionRecord,
    toolCallId: string,
    answers: AskUserAnswer[],
  ): { status: "ok" } | { status: "missing" } | { status: "answered" } | { status: "invalid"; error: string } {
    this.assertRecordLive(record);
    record.lastUsedAt = Date.now();
    const pending = record.questions.get(toolCallId);
    if (!pending) return { status: "missing" };
    if (pending.settled) return { status: "answered" };
    const error = validateAskUserAnswers(pending.questions, answers, pending.kind);
    if (error) return { status: "invalid", error };
    // 質問順に揃える (details / モデル向け text の並びを送信順に依存させない)
    const ordered = [...answers].sort((a, b) => a.index - b.index);
    // 承認は回答の受理時に BFF 側で記録する。ツールの戻り値やラベル文字列から確定しない
    let approvalChanged = false;
    if (pending.kind === "network_access") {
      if (approvalOf(ordered[0])) {
        approvalChanged = !this.networkAccess.isApproved(record.id);
        this.networkAccess.approve(record.id);
        // 承認は 443 全体を開くので、ホストごとの拒否の記録は残さない
        this.networkAccess.clearDenials(record.id);
      } else {
        approvalChanged = this.networkAccess.isApproved(record.id);
        this.networkAccess.revoke(record.id);
        // 拒否はカードに出た接続先だけの話。別ホストは次の確認として通す
        const host = pending.questions[0]?.host;
        if (host !== undefined) this.networkAccess.recordDenial(record.id, host, this.inputGeneration(record.id));
      }
    }
    if (pending.kind === "publish_content") this.settlePublishQuestion(record, toolCallId, pending, ordered);
    settleQuestion(pending, () => pending.resolve(ordered));
    // 承認の実効が変わったら、回答していないクライアントの表示も揃える。カードを出さない判断は
    // payload の networkAccess を読むため、古いままだと済んだ承認を聞き直す表示が残る
    if (approvalChanged) this.emitResync(record);
    return { status: "ok" };
  }

  publishBlockOf(sessionId: string, sourcePath: string): "denied" | "pending" | undefined {
    if (this.publishDenials.isDenied(sessionId, sourcePath, this.inputGeneration(sessionId))) return "denied";
    const pending = [...(this.records.get(sessionId)?.questions.values() ?? [])].some(
      (question) => !question.settled && question.publishSource === sourcePath,
    );
    return pending ? "pending" : undefined;
  }

  isRunActive(sessionId: string): boolean {
    const record = this.records.get(sessionId);
    if (!record || this.closing || record.stopping || this.deleting.has(sessionId)) return false;
    return record.run?.status === "running" && record.run.stopRequested !== true;
  }

  /**
   * 公開の承認カードを出す。中身は非同期に計算するため `tool_start` には載らず、待機に入った時点で
   * 実行中のツールへ書いてから差分を配る (resync は同じツールの記録から復元する)。
   */
  async askPublish(
    ...[sessionId, toolCallId, { questions, publish, sourcePath }, signal]: Parameters<
      PublishApprovalSessions["askPublish"]
    >
  ): Promise<AskUserAnswer[]> {
    const record = this.records.get(sessionId);
    if (!record) throw new Error(`Session not found: ${sessionId}`);
    const answered = this.askQuestion(record, toolCallId, [...questions], signal, "publish_content", {
      publishSource: sourcePath,
    });
    if (record.questions.has(toolCallId)) {
      this.patchToolQuestion(record, toolCallId, {
        questions: [...questions],
        publish,
        waitStartedAt: Date.now(),
      });
      this.emit(record, "status", { state: "question", text: "回答を待っています…" });
    }
    return answered;
  }

  /** GitHub へ書き込むツールの実体のうち、会話のオン / オフと承認の待機 */
  githubPullRequestSessions(): GithubPullRequestSessions {
    return {
      githubGrantOf: (sessionId) => this.records.get(sessionId)?.githubGrant,
      publishBlockOf: (sessionId, source) => this.publishBlockOf(sessionId, source),
      askApproval: (...args) => this.askGithubApproval(...args),
      updateCard: (sessionId, toolCallId, card) => {
        const record = this.records.get(sessionId);
        if (record) this.patchToolQuestion(record, toolCallId, card);
      },
    };
  }

  private async askGithubApproval(
    ...[sessionId, toolCallId, request, signal]: Parameters<GithubPullRequestSessions["askApproval"]>
  ): Promise<AskUserAnswer[]> {
    const { questions, card, diff, source, grant } = request;
    const [kind, { expiresAt, publicationId }] =
      "pullRequest" in card
        ? (["github_pull_request", card.pullRequest] as const)
        : "githubComment" in card
          ? (["github_comment", card.githubComment] as const)
          : "githubReview" in card
            ? (["github_review", card.githubReview] as const)
            : (["github_issue", card.githubIssue] as const);
    const record = this.records.get(sessionId);
    if (!record) throw new Error(`Session not found: ${sessionId}`);
    if (record.githubGrant !== grant) throw new GithubApprovalEndedError("off");
    if (!this.isRunActive(sessionId)) throw new GithubApprovalEndedError("stopped");
    const answered = this.askQuestion(record, toolCallId, [...questions], signal, kind, {
      publishSource: source,
      github: { publicationId, diff, expiresAt },
    });
    if (record.questions.has(toolCallId)) {
      this.patchToolQuestion(record, toolCallId, {
        questions: [...questions],
        ...card,
        waitStartedAt: Date.now(),
      });
      this.emit(record, "status", { state: "question", text: "回答を待っています…" });
    }
    const timer = setTimeout(
      () => this.endGithubApprovals(record, "expired", toolCallId),
      Math.max(0, expiresAt - Date.now()),
    );
    timer.unref();
    return answered.finally(() => clearTimeout(timer));
  }

  /** 承認待ちの全差分。大きいのでカードには載せない */
  pullRequestDiff(record: SessionRecord, toolCallId: string, publicationId: string): string | undefined {
    const pending = record.questions.get(toolCallId);
    if (!pending || pending.settled || pending.github?.publicationId !== publicationId) return undefined;
    return pending.github.diff;
  }

  /** この会話で承認を求めた公開か。分岐で複製された記録は、元の会話のものとして除く */
  ownsPublication(record: SessionRecord, publicationId: string): boolean {
    const entries = historyEntriesOf(record.session).map((entry) => entry.message);
    return [...entries, ...record.session.messages].some((message) => {
      const { details } = (message ?? {}) as { details?: GithubPullRequestDetails };
      const card = details?.pullRequest;
      return card?.publicationId === publicationId && card.sessionId === record.id;
    });
  }

  /**
   * PIN での承認。照合を待つ間に承認が無効になっていないかを確かめ直し、受理までを同期に行う。
   * オフや停止と重なっても、先に成立したどちらか一方だけになる
   */
  async approveGithub(
    record: SessionRecord,
    { toolCallId, publicationId }: { toolCallId: string; publicationId: string },
    verify: () => Promise<void>,
  ): Promise<"ok" | "missing" | "answered"> {
    this.assertRecordLive(record);
    const pending = record.questions.get(toolCallId);
    const before = githubApprovalState(pending, publicationId);
    if (pending === undefined || before !== "ok") return before;
    await verify();
    const current = record.questions.get(toolCallId);
    if (current !== pending || !this.isRunActive(record.id)) return "missing";
    if (githubApprovalState(pending, publicationId) !== "ok") return "answered";
    if (pending.github !== undefined && pending.github.expiresAt <= Date.now()) {
      this.endGithubApprovals(record, "expired", toolCallId);
      return "missing";
    }
    this.answerGithub(record, toolCallId, pending, true);
    return "ok";
  }

  /** 「やめる」。PIN は求めないが、承認と同じく待機中の候補への回答だけを受ける */
  declineGithub(
    record: SessionRecord,
    { toolCallId, publicationId }: { toolCallId: string; publicationId: string },
  ): "ok" | "missing" | "answered" {
    this.assertRecordLive(record);
    const pending = record.questions.get(toolCallId);
    const state = githubApprovalState(pending, publicationId);
    if (pending && state === "ok") this.answerGithub(record, toolCallId, pending, false);
    return state;
  }

  private answerGithub(record: SessionRecord, toolCallId: string, pending: PendingQuestion, approval: boolean): void {
    record.lastUsedAt = Date.now();
    const answers: AskUserAnswer[] = [{ index: 0, approval }];
    this.settlePublishQuestion(record, toolCallId, pending, answers);
    settleQuestion(pending, () => pending.resolve(answers));
  }

  /** 公開の承認の受理。拒否は公開元と入力の世代で記録し、ツールの戻り値や文言から決めない */
  private settlePublishQuestion(
    record: SessionRecord,
    toolCallId: string,
    pending: PendingQuestion,
    answers: AskUserAnswer[],
  ): void {
    const approved = approvalOf(answers[0]);
    if (!approved && pending.publishSource !== undefined) {
      this.publishDenials.record(record.id, pending.publishSource, this.inputGeneration(record.id));
    }
    // 公開が終わるまで `tool_end` は来ない。回答と待機の終わりを先に配り、入力欄と経過時間を戻す
    this.patchToolQuestion(record, toolCallId, { answers, waitEndedAt: Date.now() });
    if (approved) this.emit(record, "status", { state: "tool", text: "公開しています…" });
  }

  private patchToolQuestion(
    record: SessionRecord,
    toolCallId: string,
    patch: Omit<SSEEventData["tool_question"], "id">,
  ): void {
    const tool = record.tools.get(toolCallId);
    if (tool) Object.assign(tool, patch);
    this.emit(record, "tool_question", { id: toolCallId, ...patch });
  }

  /**
   * 未 settle の待機を取り消す (stop / finish / delete / close)。settle 済みの tombstone は残し、
   * 同じ toolCallId への 2 回目の回答を 409 のままにする。
   */
  private cancelQuestions(record: SessionRecord): void {
    for (const [toolCallId, pending] of record.questions) {
      if (pending.settled) continue;
      record.questions.delete(toolCallId);
      settleQuestion(pending, () => pending.reject(new Error("ask_user was cancelled")));
    }
  }

  /**
   * 手動 compaction。SDK の compact() の完了を待ち、成功時は entry の保存まで排他を保持する。
   * 開始 / 終端の配信順序と失敗の分類は docs/compaction.md / docs/api-session-runtime.md を正とする。
   */
  async compact(record: SessionRecord): Promise<SessionCompactionResult> {
    this.assertRecordLive(record);
    if (this.closing) throw httpError(503, "サーバーを終了しています");
    const { session } = record;
    const runCompact = session.compact?.bind(session);
    if (!runCompact) throw httpError(501, "このランタイムは手動圧縮に対応していません");
    // 実効 busy は BFF の flag で見る。SDK の isIdle はキュー / 設定変更を知らないため併せて見る
    if (this.isBusy(record) || session.isStreaming || session.isIdle === false || record.changingSettings) {
      throw httpError(409, "会話が実行中のため圧縮できません");
    }
    // 配信は直後の開始の resync に載せる
    this.applyModelDefinition(record);
    // 排他は最初の await より前に立て、task も同期で登録する (二重 POST / stop / delete の取りこぼしを防ぐ)
    record.compacting = true;
    record.compactionStartedAt = Date.now();
    // 開始は resync だけ。client は payload の status / compactionStartedAt から表示を導出する。
    // SDK は待ちが無ければ compaction_end を同期で emit するため、listener の購読より先に配る
    this.emitResync(record);
    const task = this.runCompaction(record, runCompact);
    record.compactionTask = task;
    const failure = await task;
    if (failure) throw failure.error;
    return { sessionId: record.id, status: this.statusOf(record) };
  }

  /**
   * compaction の本体。成功時は保存完了まで排他を保持し、終端は resync → status の順に配る。
   * 失敗・中止は `compaction` を配らず、finally で解放してから同じ順で終端を配る。
   */
  private async runCompaction(
    record: SessionRecord,
    runCompact: () => Promise<unknown>,
  ): Promise<CompactionFailure | undefined> {
    const { session } = record;
    let unsubscribe: () => void = () => {};
    let sdkFailure: CompactionFailure | undefined;
    let saveFailure: CompactionFailure | undefined;
    let savedCount = 0;
    try {
      unsubscribe = session.subscribe((event: PiSessionEvent) => {
        if (event.type !== "compaction_end") return;
        // 履歴が変わったときだけ 1 件配る。resync は保存後の終端処理が担う
        const startedAt = record.compactionStartedAt;
        const compactions = recordCompactionOutcome({
          session,
          compactionMeta: record.compactionMeta,
          masker: this.masker,
          cwd: workspaceAbs(this.rootCwd, record.workdir),
          event,
          ...(startedAt === undefined ? {} : { durationMs: Date.now() - startedAt }),
        });
        if (!compactions) return;
        this.emit(record, "compaction", {
          compaction: compactions[compactions.length - 1],
          count: compactions.length,
        });
      });
      await runCompact();
      // SDK は entry を SessionManager へ積んでから解決する。排他を保持したまま保存する
      await this.persist(record);
      // pump や他の保存で値が変わる前 (await persist の直後) に控える
      const saveError = record.persistError;
      if (saveError !== undefined) {
        const reason = this.masker.mask(saveError);
        saveFailure = {
          error: httpError(500, `会話の保存に失敗しました: ${reason}`),
          text: `コンテキストを圧縮しましたが、保存に失敗しました: ${reason}`,
        };
      } else {
        savedCount = this.compactionsOf(record).length;
      }
    } catch (error) {
      sdkFailure = compactionFailure(error);
      if (sdkFailure.error.statusCode === 500) {
        console.warn(`[u7agent] コンテキストの圧縮に失敗しました (${record.id}): ${messageFor(error)}`);
      }
    } finally {
      unsubscribe();
      record.compacting = false;
      record.compactionStartedAt = undefined;
      record.compactionTask = undefined;
    }
    const failure = sdkFailure ?? saveFailure;
    if (this.canPublishCompaction(record)) {
      // 終端は resync → status の順 (client は resync を状態の正、status を文言として扱う)
      this.emitResync(record);
      this.emit(record, "status", {
        state: "compacting",
        text: failure ? failure.text : `コンテキストを圧縮しました（${savedCount}回目）`,
      });
      // 終端処理の後に 1 回だけ pump する (圧縮中は pump が止まっている)
      if (record.queue.length > 0) this.pump(record);
    }
    return failure;
  }

  /**
   * 文脈のリセット。SDK の現行ブランチを境界の entry から始め直し、境界より前をモデルへ渡さない。
   * 履歴は消さず、保存と復元は SDK の entry 列のままなので、復元後も同じ文脈になる。
   */
  async resetContext(
    record: SessionRecord,
    options: { expectHistoryTail: string; expectSpaceId: string },
  ): Promise<SessionContextResetResponse> {
    return this.track(() => this.resetContextUntracked(record, options));
  }

  private async resetContextUntracked(
    record: SessionRecord,
    options: { expectHistoryTail: string; expectSpaceId: string },
  ): Promise<SessionContextResetResponse> {
    this.assertRecordLive(record);
    const manager = record.session.sessionManager;
    if (!manager?.resetLeaf || !manager.appendCustomEntry || !record.session.refreshContext) {
      throw httpError(501, "このランタイムはコンテキストのクリアに対応していません");
    }
    // 先行の load / 引っ越し / メタ更新を待ってから予約する (クリアと同じ lifecycle)
    const operation = (async () => {
      for (const pending of [
        this.lifecycle.get(record.id),
        this.metaUpdates.get(record.id),
        this.pinUpdates.get(record.id),
      ]) {
        if (pending) await pending.catch(() => {});
      }
      return this.applyContextReset(record, options);
    })();
    const settled = operation.then(
      () => {},
      () => {},
    );
    this.lifecycle.set(record.id, settled);
    try {
      return await operation;
    } finally {
      if (this.lifecycle.get(record.id) === settled) this.lifecycle.delete(record.id);
    }
  }

  /** 待機の後に条件を確かめ直し、確かめてから境界を書くまでは await を挟まない */
  private async applyContextReset(
    record: SessionRecord,
    { expectHistoryTail, expectSpaceId }: { expectHistoryTail: string; expectSpaceId: string },
  ): Promise<SessionContextResetResponse> {
    this.assertRecordLive(record);
    // 待機の後に引っ越しが確定していたら、移動先の会話へ効かせない (クリアと同じ 404)
    if ((this.spaceOfId(record.id) ?? "default") !== expectSpaceId) throw httpError(404, "Session not found");
    const { session } = record;
    const awaiting = [...record.questions.values()].some((pending) => !pending.settled);
    if (
      this.isBusy(record) ||
      session.isStreaming ||
      session.isIdle === false ||
      record.changingSettings ||
      record.stopping ||
      awaiting
    ) {
      throw httpError(
        409,
        "実行中・回答待ち・キュー待ち・圧縮中・設定変更中・停止処理中はコンテキストをクリアできません",
      );
    }
    if (record.meta.handoffCleanup) throw httpError(409, HANDOFF_CLEANUP_PENDING_MESSAGE);
    if (record.meta.historyCleanup) throw httpError(409, HISTORY_CLEANUP_PENDING_MESSAGE);
    // 確認した時点から会話が進んでいたら、新しい発言まで文脈外にしてしまうため確認し直させる
    if ((historyTailOf(session) ?? "") !== expectHistoryTail) throw httpError(409, HISTORY_CHANGED_MESSAGE);
    if (session.messages.length === 0) throw httpError(409, "モデルに渡る内容が無いためクリアできません");
    const manager = session.sessionManager;
    const previousLeafId = manager?.getLeafId?.() ?? null;
    // 保存が確定するまで会話を進めさせない。失敗したときは境界を取り除いて、表示・実行・再起動後を揃える
    record.resettingContext = true;
    try {
      let boundaryId: string | undefined;
      let dropped: DroppedTitleMaterial | undefined;
      let reverted = false;
      // 境界とタイトル材料の変更は、保存の直列化の中で適用する (先行の保存が境界だけを先に書かない)。
      // meta は JSONL より先に書かれるため、材料の変更も同じ保存に載り、別の書込みが要らない
      const change: PersistChange = {
        apply: () => {
          dropped = this.dropTitleMaterialBeforeReset(record);
          manager?.resetLeaf?.();
          // 旧 entry を書き直さず、閉じる文脈の表示を復元できるようにする。
          const previousAgent = legacyAssistantAgentOf(record);
          boundaryId = manager?.appendCustomEntry?.(CONTEXT_RESET_CUSTOM_TYPE, {
            at: Date.now(),
            ...(previousAgent === undefined ? {} : { previousAgent }),
          });
          session.refreshContext?.();
        },
        revert: () => {
          if (manager === undefined || boundaryId === undefined) return;
          reverted = discardAppendedEntry(manager, boundaryId, previousLeafId);
          if (!reverted) return;
          session.refreshContext?.();
          if (dropped !== undefined) this.restoreTitleMaterial(record, dropped);
        },
      };
      const failure = await this.persist(record, { change });
      if (boundaryId === undefined) {
        // 永続化の無い会話はメモリだけに適用する。別世代に差し替わっていたら書かない
        this.assertRecordLive(record, { allowResetting: true });
        change.apply();
      } else if (failure !== undefined) {
        // 待機中に境界を見た購読者にも、取り除いた後の状態を配る
        this.emitResync(record);
        // 取り除いた材料を meta にも戻す (失敗しても次の保存が record から書き直す)
        if (reverted) await this.persist(record, { jsonl: false });
        throw httpError(500, `会話の保存に失敗しました: ${this.masker.mask(failure)}`);
      }
      const agentRefreshed = await this.refreshAgentAfterReset(record);
      this.emitResync(record);
      return {
        sessionId: record.id,
        status: this.statusOf(record),
        ...(agentRefreshed ? {} : { agentRefreshFailed: true }),
      };
    } finally {
      record.resettingContext = false;
    }
  }

  /** 境界は確定済みなので、反映だけの失敗では戻さない。文脈は空のままで、交代の操作からやり直せる */
  private async refreshAgentAfterReset(record: SessionRecord): Promise<boolean> {
    try {
      const resolved = this.newerAgentOf(record);
      if (resolved) await this.replaceAgentSnapshot(record, resolved);
      return true;
    } catch (error) {
      console.warn(
        `[u7agent] agent refresh after context reset failed: ${record.id}: ${this.masker.mask(messageFor(error))}`,
      );
      return false;
    }
  }

  /**
   * 未要約の会話は、リセット前の依頼を AI 要約の材料から外し、次の依頼を採る。試行済み・手動改名は
   * 1 会話 1 試行と手動の保護をそのまま守るため触れない。外した値は、保存に失敗したときに戻す。
   */
  private dropTitleMaterialBeforeReset(record: SessionRecord): DroppedTitleMaterial | undefined {
    if (record.titleAttempt !== undefined || record.titleOrigin === "manual" || record.title === "") return undefined;
    const dropped: DroppedTitleMaterial = {
      request: record.titleRequest,
      metaRequest: record.meta.titleRequest,
      stale: record.meta.titleRequestStale === true,
    };
    delete record.titleRequest;
    delete record.meta.titleRequest;
    record.meta.titleRequestStale = true;
    return dropped;
  }

  private restoreTitleMaterial(record: SessionRecord, dropped: DroppedTitleMaterial): void {
    if (dropped.request !== undefined) record.titleRequest = dropped.request;
    if (dropped.metaRequest !== undefined) record.meta.titleRequest = dropped.metaRequest;
    if (dropped.stale) record.meta.titleRequestStale = true;
    else delete record.meta.titleRequestStale;
  }

  /** 削除中 / close 中は終端の配信と pump を抑止する (保存と flush は呼び出し側が待つ) */
  private canPublishCompaction(record: SessionRecord): boolean {
    return !this.closing && !this.deleting.has(record.id) && this.records.get(record.id) === record;
  }

  /**
   * `after` より後のバッファ済みエントリをリプレイする。復元で seq が 0 に戻っているため、
   * 世代 (`<generation>:<seq>`) が一致しない場合はリプレイせず resync を送る。
   */
  /** live な record の同期取得 (未ロードは resolve を使う) */
  get(id: string): SessionRecord | undefined {
    return this.records.get(id);
  }

  subscribe(
    record: SessionRecord,
    after: string | number | undefined,
    send: (entry: EventEntry) => void,
    close?: () => void,
  ): () => void {
    const subscriber: SessionSubscriber = { send, close };
    record.subscribers.add(subscriber);
    // 購読の確立 / リプレイの前に、保留中の thinking 末尾を配らない (古い tail を復元しない)。
    // masker は残るため、次の delta は普通に配れる
    record.run?.cancelThinking?.();
    const cursor = parseEventCursor(after === undefined ? undefined : String(after));
    const earliest = record.events.length > 0 ? record.events[0].seq : record.seq + 1;
    // 世代が一致しないカーソルは差分に使わない (seq は復元で 0 に戻るため数値だけでは同定できない)
    const usable = cursor?.generation === record.generation;
    if (!cursor || !usable || cursor.seq > record.seq || cursor.seq + 1 < earliest) {
      try {
        send({ seq: record.seq, type: "resync", data: this.payload(record), at: Date.now() });
      } catch (error) {
        // payload の失敗で購読者だけが残ると sweep 対象外になるため、登録を戻してから投げる
        record.subscribers.delete(subscriber);
        throw error;
      }
    } else {
      // 待機イベントのリプレイは `serverNow` が発行時点のままで、残り時間が過大になる。
      // retry のリプレイを含むときは、現在の serverNow を持つスナップショットで上書きする。
      let retryReplayed = false;
      for (const entry of record.events) {
        if (entry.seq <= cursor.seq) continue;
        // リプレイは phase の status だけを復元する。live の thinking 末尾は過去の delta から作れず、
        // 古い tail を再表示しないため落とす
        send(withoutThinking(entry));
        if (entry.type === "run_retry" && entry.data.retry !== null) retryReplayed = true;
      }
      if (retryReplayed) send({ seq: record.seq, type: "resync", data: this.payload(record), at: Date.now() });
    }
    return () => record.subscribers.delete(subscriber);
  }

  payload(record: SessionRecord): SessionPayload {
    return projectSessionPayload({
      record,
      status: this.statusOf(record),
      cwd: this.cwdOf(record),
      masker: this.masker,
      rootCwd: this.rootCwd,
      networkAccess: {
        mode: networkAccessMode(),
        approved: this.networkAccess.isApproved(record.id),
        ...(networkAccessMode() === "ask" ? { approval: record.networkApproval } : {}),
      },
      githubPublish: allowsGithub(record.agent) ? record.githubGrant !== undefined : undefined,
    });
  }

  compactionsOf(record: SessionRecord): CompactionInfo[] {
    return compactionsOf(record, this.masker, workspaceAbs(this.rootCwd, record.workdir));
  }

  /** 全履歴のカーソルページ。切り出しと状態導出は history-projection の純関数が持つ */
  history(record: SessionRecord, options: { before?: string; limit?: number }) {
    return projectHistoryPage({
      record,
      masker: this.masker,
      cwd: workspaceAbs(this.rootCwd, record.workdir),
      ...options,
    });
  }

  /** 会話 1 件の時間とトークンの分析。時間の記録を読めなくても、履歴から分かる分は返す */
  analytics(record: SessionRecord): SessionAnalytics {
    let runs: RunMetricsRow[] = [];
    try {
      runs = this.runMetrics?.loadRunMetrics(record.id) ?? [];
    } catch (error) {
      console.warn(`[u7agent] run metrics load failed: ${this.masker.mask(messageFor(error))}`);
    }
    return projectSessionAnalytics({
      sessionId: record.id,
      entries: historyEntriesOf(record.session),
      runIdOf: (entry) =>
        (record.userMessageSends.get(entry.message as object) ?? record.entrySends.get(String(entry.id)))?.runId,
      runs,
      activeRunId: record.run?.status === "running" ? record.run.id : undefined,
      contextWindow: contextUsageOf(record.session)?.contextWindow,
      masker: this.masker,
    });
  }

  contextBreakdown(record: SessionRecord): ContextBreakdown {
    return projectContextBreakdown(record.session, this.masker);
  }

  summary(record: SessionRecord, shared?: ReadonlySet<string>): SessionSummary {
    // settle 済みの entry は同じ toolCallId への 2 回目を 409 にする tombstone として残る
    const awaiting = [...record.questions.values()].filter((pending) => !pending.settled);
    return projectSessionSummary({
      record,
      status: this.statusOf(record),
      awaitingAnswer: awaiting.length > 0,
      awaitingSince: awaiting.reduce<number | undefined>(
        (oldest, pending) => (oldest === undefined ? pending.createdAt : Math.min(oldest, pending.createdAt)),
        undefined,
      ),
      lastRunDurationMs: record.run ? record.runOutcomes.get(record.run.id)?.durationMs : undefined,
      masker: this.masker,
      cwd: workspaceAbs(this.rootCwd, record.workdir),
      hasRawLog: this.hasRawLogOf(record.id, record.storeDir, record.meta),
      serveCommand: this.serveCommandOf(record.workdir),
      canDeleteFiles: this.canDeleteFilesOf(record.id, record.meta, record.workdir, shared),
    });
  }

  /**
   * その作業ディレクトリの serve 成功実績。cwd を共有する会話は同じ値を返し、
   * 実績が無い会話は null (他ディレクトリの実績は返さない)。
   */
  private serveCommandOf(workdir: string): ServeCommand | null {
    const stored = this.serveCommands?.getServeCommand(workdir);
    return stored ? { cwd: stored.cwd, command: stored.command } : null;
  }

  /**
   * 生ログ (session.jsonl) がディスクにあるか。一覧の「生ログをダウンロード」の出し分けに使う。
   * 片付け待ちの会話は、ファイルが残っていても古い履歴を配らないため無いものとして扱う。
   */
  private hasRawLogOf(id: string, storeDir: string, meta?: SessionMeta): boolean {
    if (meta?.handoffCleanup || meta?.historyCleanup) return false;
    return storeDir !== "" && existsSync(sessionJsonlPath(id, storeDir));
  }

  /**
   * 生ログ (`session.jsonl`) の実体。破損 JSONL でも取れるよう **SDK を開かない** (上限なし・HTTP がストリーム返却)。
   * 未永続化 / 破棄後は `missing`、会話自体が無ければ `unknown` (経路はどちらも 404)。
   */
  async rawLogOfId(
    id: string,
  ): Promise<{ state: "unknown" } | { state: "missing" } | { state: "ok"; path: string; bytes: number }> {
    const meta = this.records.get(id)?.meta ?? this.descriptors.get(id);
    if (!meta) return { state: "unknown" };
    // 片付け待ちは、ファイルが残っていても旧データを返さない (開く要求と同じ扱い)
    if (meta.handoffCleanup || meta.historyCleanup) return { state: "missing" };
    if (!this.storeDir) return { state: "missing" };
    const path = sessionJsonlPath(id, this.storeDir);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return { state: "missing" };
    return { state: "ok", path, bytes: info.size };
  }

  /**
   * 不具合の切り分け用のダンプ。live な record は全項目を、未ロードの会話は保存済み meta だけを返す
   * (SDK の復元で状態を変えない。壊れた JSONL でもメタは取れる)。未知の id は undefined。
   */
  async diagnosticsOf(id: string): Promise<SessionDiagnostics | undefined> {
    const raw = await this.rawLogOfId(id);
    const rawInfo = { available: raw.state === "ok", ...(raw.state === "ok" ? { bytes: raw.bytes } : {}) };
    const record = this.records.get(id);
    if (record) {
      return projectSessionDiagnostics({
        masker: this.masker,
        input: {
          sessionId: record.id,
          generation: record.generation,
          seq: record.seq,
          events: record.events,
          status: this.statusOf(record),
          queueSendIds: record.queue.map((item) => item.sendId),
          run: record.run
            ? {
                id: record.run.id,
                status: record.run.status,
                startedAt: record.run.startedAt,
                ...(record.run.endedAt !== undefined ? { endedAt: record.run.endedAt } : {}),
                totalRetryCount: record.run.totalRetryCount,
                ...(record.run.retry ? { retry: record.run.retry } : {}),
                ...(record.run.errorCode ? { errorCode: record.run.errorCode } : {}),
                ...(record.run.error ? { error: record.run.error } : {}),
              }
            : null,
          questions: [...record.questions].map(([toolCallId, pending]) => ({
            toolCallId,
            questionCount: pending.questions.length,
            settled: pending.settled,
          })),
          title: { origin: record.titleOrigin, ...(record.titleAttempt ? { attempt: record.titleAttempt } : {}) },
          meta: {
            spaceId: record.meta.spaceId ?? "default",
            agentId: record.agentId,
            agentName: record.agent.name,
            workdir: record.workdir,
            createdAt: record.createdAt,
            lastUsedAt: record.lastUsedAt,
            messageCount: record.meta.messageCount,
            ...(modelLabel(record.session.model) ? { model: modelLabel(record.session.model) } : {}),
            ...(record.session.thinkingLevel ? { thinkingLevel: record.session.thinkingLevel } : {}),
            notify: record.notify,
            pinned: record.pinned,
            ...(record.persistError ? { persistError: record.persistError } : {}),
            ...(record.sendsError ? { sendsError: record.sendsError } : {}),
            sendsDirty: record.sendsDirty,
          },
          raw: rawInfo,
        },
      });
    }
    const meta = this.descriptors.get(id);
    if (!meta) return undefined;
    const metaAttempt = settledTitleAttemptOf(meta.titleAttempt);
    return projectSessionDiagnostics({
      masker: this.masker,
      input: {
        sessionId: meta.id,
        generation: "",
        seq: 0,
        events: [],
        status: "idle",
        queueSendIds: [],
        run: null,
        questions: [],
        title: { origin: titleOriginOf(meta), ...(metaAttempt ? { attempt: metaAttempt } : {}) },
        meta: {
          spaceId: meta.spaceId ?? "default",
          agentId: meta.agentId,
          agentName: meta.agent.name,
          workdir: this.placementOf(meta).workdir,
          createdAt: meta.createdAt,
          lastUsedAt: meta.lastUsedAt,
          messageCount: meta.messageCount,
          ...(meta.model ? { model: meta.model } : {}),
          ...(meta.thinkingLevel ? { thinkingLevel: meta.thinkingLevel } : {}),
          notify: meta.notify === true,
          pinned: meta.pinned === true,
          sendsDirty: false,
        },
        raw: rawInfo,
      },
    });
  }

  private summaryOfMeta(meta: SessionMeta, shared?: ReadonlySet<string>): SessionSummary {
    const workdir = this.placementOf(meta).workdir;
    return {
      sessionId: meta.id,
      spaceId: meta.spaceId ?? "default",
      title: meta.title || "無題の会話",
      titleSummary: titleSummaryOf(
        { origin: titleOriginOf(meta), attempt: settledTitleAttemptOf(meta.titleAttempt) },
        this.masker,
      ),
      agentId: meta.agentId,
      agentName: meta.agent.name,
      status: "idle",
      queueDepth: 0,
      notify: meta.notify === true,
      pinned: meta.pinned === true,
      canHandoff: true,
      ...(this.canDeleteFilesOf(meta.id, meta, workdir, shared) ? { canDeleteFiles: true } : {}),
      ...(meta.handoffCleanup ? { handoffCleanup: true } : {}),
      ...(meta.historyCleanup ? { historyCleanup: true } : {}),
      hasRawLog: this.hasRawLogOf(meta.id, this.storeDir ?? "", meta),
      serveCommand: this.serveCommandOf(workdir),
      messageCount: meta.messageCount,
      createdAt: meta.createdAt,
      lastUsedAt: meta.lastUsedAt,
      ...(meta.model ? { model: meta.model } : {}),
      ...(meta.parentSessionId ? { parentSessionId: meta.parentSessionId } : {}),
    };
  }

  /** 一覧に出る会話のタイトル。未知の会話は undefined */
  titleOfId(id: string): string | undefined {
    const record = this.records.get(id);
    if (record) return record.title || "無題の会話";
    const meta = this.descriptors.get(id);
    return meta ? meta.title || "無題の会話" : undefined;
  }

  /**
   * 会話の作業ディレクトリ (root 相対)。SDK セッションを開かずに解決する (serve の状態 API が
   * 閲覧中の会話から見た実績を引くために使う)。live でも descriptor でも同じ規則で、未知は undefined。
   */
  workdirOfId(id: string): string | undefined {
    const live = this.records.get(id);
    if (live) return live.workdir;
    const meta = this.descriptors.get(id);
    if (!meta) return undefined;
    return this.placementOf(meta).workdir;
  }

  /**
   * 同じ作業フォルダを使う live 会話が実行 / キュー待ち / 圧縮中か (旧形式の分岐のみ親 scratch を共有、SDK は開かない)。
   * `exceptSessionId` は自分の実行中に公開を求めるツールが呼び出し元だけを除外するために渡す。
   */
  busyInWorkdir(workdir: string, exceptSessionId?: string): boolean {
    for (const record of this.records.values()) {
      if (record.id === exceptSessionId) continue;
      if (record.workdir === workdir && this.isBusy(record)) return true;
    }
    return false;
  }

  spaceOfId(id: string): string | undefined {
    const meta = this.records.get(id)?.meta ?? this.descriptors.get(id);
    return meta ? (meta.spaceId ?? "default") : undefined;
  }

  /** SessionPayload.cwd は rootCwd 相対。`placementOf` が決めた作業フォルダ (root は永続化なしの既定スペースだけ) */
  cwdOf(record: SessionRecord): string {
    return record.workdir;
  }

  /** 旧 API 互換: live な session を削除する (deleteSession と同じ) */
  async destroy(record: SessionRecord): Promise<void> {
    await this.deleteSession(record.id);
  }

  /**
   * セッション削除 (未認証・破損 JSONL でも消せるよう SDK を開かない)。`deleteFiles` 時だけ専用フォルダ・添付も消す。
   * `expectSpaceId` は `move` 等の待機後に再確認し、不一致なら削除せず false を返す。
   */
  async deleteSession(
    id: string,
    { expectSpaceId, deleteFiles = false }: { expectSpaceId?: string; deleteFiles?: boolean } = {},
  ): Promise<boolean> {
    if (!this.records.has(id) && !this.descriptors.has(id)) return false;
    this.deleting.add(id);
    try {
      const pending = this.lifecycle.get(id);
      if (pending) await pending.catch(() => {});
      const pendingMeta = this.metaUpdates.get(id);
      if (pendingMeta) await pendingMeta.catch(() => {});
      const pendingPin = this.pinUpdates.get(id);
      if (pendingPin) await pendingPin.catch(() => {});
      if (expectSpaceId !== undefined) {
        const meta = this.records.get(id)?.meta ?? this.descriptors.get(id);
        if (meta && (meta.spaceId ?? "default") !== expectSpaceId) return false;
      }
      let folders: { workdir: string; uploads: string } | undefined;
      if (deleteFiles) {
        const meta = this.records.get(id)?.meta ?? this.descriptors.get(id);
        if (!meta) return false;
        const workdir = this.records.get(id)?.workdir ?? this.placementOf(meta).workdir;
        const plan = this.sessionFolderPlan(id, meta, workdir);
        if (plan.kind !== "ok") {
          const message =
            plan.kind === "missing"
              ? "この会話には削除できる作業フォルダがありません"
              : "他の会話と共有している作業フォルダまたは添付は削除できません";
          throw httpError(409, message);
        }
        if (!this.workspace) throw httpError(503, SANDBOX_SETUP_REQUIRED_MESSAGE);
        await assertNoFollowParentsSandbox(this.capabilities);
        folders = plan;
      }
      // 承認は live な record の有無に依らず消す (sweep 済みの会話も消せる。同じ id の再利用へ持ち越さない)
      this.networkAccess.revoke(id);
      this.networkAccess.clearDenials(id);
      this.publishDenials.clear(id);
      this.inputGenerations.delete(id);
      const record = this.records.get(id);
      if (record) {
        record.queue = [];
        // 削除は finish を通らないため、回答待ちもここで取り消す (abort の signal に依存しない)
        this.cancelQuestions(record);
        // 先に task を持ち、abort の後にその settle を待つ (削除中の保存は persist のガードが no-op にする)
        const compaction = record.compactionTask;
        // 要約の実行中に消すと、消えた会話へタイトルを書き戻す。abort の前に取り消す
        this.titleProgress.cancel(record);
        if (this.isBusy(record) || record.session.isStreaming) await record.session.abort().catch(() => {});
        await compaction?.catch(() => {});
        await this.flush(record);
        if (folders) await this.deleteSessionFolders(folders);
        record.session.dispose?.();
        this.records.delete(id);
        this.notifyDeleted(record);
      } else if (folders) {
        await this.deleteSessionFolders(folders);
      }
      if (this.storeDir) await removeSessionDir(this.storeDir, id);
      this.deleteMetrics(id);
      this.descriptors.delete(id);
      return true;
    } finally {
      this.deleting.delete(id);
    }
  }

  /** 作業フォルダと添付をサンドボックスへ消させる。共有と所属の検査は呼び出し側が済ませる */
  private async deleteSessionFolders(plan: { workdir: string; uploads: string }): Promise<void> {
    const workspace = this.workspace;
    if (!workspace) throw httpError(503, SANDBOX_SETUP_REQUIRED_MESSAGE);
    for (const path of [plan.workdir, plan.uploads]) {
      try {
        await deleteAppDirectory(workspace, path);
      } catch (error) {
        throw httpError(sandboxFailureStatus(error), messageFor(error));
      }
    }
  }

  /**
   * 会話の引き継ぎ (行・タイトル・ピン・通知・作成時刻は維持し履歴だけ刷新。別スペースなら作業フォルダ / 添付 / cwd キーも移動)。
   * HANDOFF.md は確定前に書き、確定後の履歴削除失敗時だけ success のまま `cleanupPending` を返す。
   */
  move(
    id: string,
    targetSpaceId: string,
    options: { agentId?: string; memo?: boolean } = {},
  ): Promise<SessionMoveResponse | undefined> {
    return this.track(() => this.moveUntracked(id, targetSpaceId, options));
  }

  private async moveUntracked(
    id: string,
    targetSpaceId: string,
    options: { agentId?: string; memo?: boolean },
  ): Promise<SessionMoveResponse | undefined> {
    // 削除側が引く引っ越し先は検証済みの値にする (moveSession と同じ正規化をここでも行う)
    const target = spaceIdOf(targetSpaceId);
    const operation = (async () => {
      // 先行の load / meta 更新 / ピン更新を待つ (record を差し替える前に descriptor を確定させる)
      for (const pending of [this.lifecycle.get(id), this.metaUpdates.get(id), this.pinUpdates.get(id)]) {
        if (pending) await pending.catch(() => {});
      }
      return this.moveSession(id, targetSpaceId, options);
    })();
    const settled = operation.then(
      () => {},
      () => {},
    );
    // resolve / deleteSession / sweep を move の完了まで待たせる (setPinned と同じ lifecycle に乗せる)
    this.lifecycle.set(id, settled);
    // 削除の claim はこれから届く要求しか止めないため、受理済みの引っ越しを対象スペースの削除が引けるようにする
    // (同じ会話に重なっても先行を隠さないよう、会話 ID ではなく操作単位で持つ)
    const pending: PendingMove = { spaceId: target, settled };
    this.pendingMoves.add(pending);
    try {
      return await operation;
    } finally {
      // 自分の登録だけを外す (同じ会話の後続の登録を消さない)
      this.pendingMoves.delete(pending);
      if (this.lifecycle.get(id) === settled) this.lifecycle.delete(id);
    }
  }

  /** 全削除の実行中か。HTTP の入口が、会話に触れる変更系を 409 にするのに使う */
  get isResetting(): boolean {
    return this.resetting;
  }

  /**
   * 全削除の開始。以後の作成・送信・分岐・移動・履歴クリア・圧縮・タイトル要約を 409 `busy` にする。
   * 戻り値は解除関数 (二重に呼んでも 1 回だけ効く)。
   */
  beginReset(): () => void {
    if (this.resetting) throw busyError("会話データを削除しています");
    this.resetting = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.resetting = false;
    };
  }

  assertNotResetting(): void {
    if (this.resetting) throw busyError("会話データを削除しています。完了してからやり直してください");
  }

  /** 全削除が完了を待つ操作として追跡する。全削除の開始後に新しく始めることはできない */
  async track<T>(operation: () => Promise<T>): Promise<T> {
    this.assertNotResetting();
    let done: () => void = () => {};
    const settled = new Promise<void>((resolve) => {
      done = resolve;
    });
    this.operations.add(settled);
    try {
      return await operation();
    } finally {
      this.operations.delete(settled);
      done();
    }
  }

  /** 追跡中の操作 (作成・分岐・履歴クリア・移動・アップロード) がすべて終わるまで待つ */
  async settleOperations(): Promise<void> {
    while (this.operations.size > 0) await Promise.all(this.operations);
  }

  /**
   * 対象スペースへ向かう受理済み引っ越しが終わるまで操作単位で待つ (claim だけでは根削除で移動元ファイルが消える)。
   * 戻り値は待った件数。
   */
  async waitForMovesInto(spaceId: string): Promise<number> {
    const pending = [...this.pendingMoves].filter((move) => move.spaceId === spaceId).map((move) => move.settled);
    await Promise.all(pending);
    return pending.length;
  }

  private async moveSession(
    id: string,
    targetSpaceId: string,
    options: { agentId?: string; memo?: boolean },
  ): Promise<SessionMoveResponse | undefined> {
    const target = spaceIdOf(targetSpaceId);
    const memo = options.memo === true;
    if (this.storeError) throw httpError(503, `会話ストアを利用できません: ${this.storeError}`);
    if (!this.storeDir) throw httpError(503, "会話の移動には会話ストアが必要です");
    if (!this.moveSandbox || !this.workspace || !this.handoffSandbox) {
      throw httpError(503, SANDBOX_SETUP_REQUIRED_MESSAGE);
    }
    const live = this.records.get(id);
    const meta = live?.meta ?? this.descriptors.get(id);
    if (!meta) return undefined;
    const fromSpace = meta.spaceId ?? "default";
    const moving = fromSpace !== target;
    if (meta.handoffCleanup) throw httpError(409, HANDOFF_CLEANUP_PENDING_MESSAGE);
    if (meta.historyCleanup) throw httpError(409, HISTORY_CLEANUP_PENDING_MESSAGE);
    // スクラッチ以外を動かさないための不変条件。スペースをまたぐ移動だけに適用し、
    // 同じスペースのエージェント交代はファイルを動かさないので owner を持つ子でも通す
    const placement = this.placementOf(meta);
    const fromWorkdir = live?.workdir ?? placement.workdir;
    const fromUploads = placement.uploads;
    // 共有相手の owner 先を消して空フォルダを作らないよう、共有中の会話は別スペースへ運ばない。
    // 子自身 (owner が自分でない) も、共有相手が既に消えていても同じ理由で断る
    if (moving && (this.workdirOwnerOf(meta) !== id || this.sharesPlacement(id, fromWorkdir, fromUploads))) {
      throw httpError(409, SHARED_PLACEMENT_MESSAGE);
    }
    if (moving && fromWorkdir !== this.scratchOf(id, fromSpace)) {
      throw httpError(400, "移動できるのは会話専用の作業フォルダだけです");
    }
    if (live && (this.isBusy(live) || live.session.isStreaming || live.changingSettings)) {
      throw httpError(409, "実行中・キュー中・設定変更中の会話は引き継げません");
    }

    const storeDir = this.storeDir;
    const files: HandoffMoveFiles = {
      storeDir,
      moveSandbox: this.moveSandbox,
      workspace: this.workspace,
      handoffSandbox: this.handoffSandbox,
      cwdKeys: this.cwdKeys,
    };
    // 移動先も owner 経由で解く (同じスペースの引き継ぎでは共有フォルダのまま、メモはそこへ書く)
    const toWorkdir = this.scratchOf(this.workdirOwnerOf(meta), target);
    const toUploads = sessionUploadsRel(this.uploadsOwnerOf(meta), target);
    // 古い値の保存が移動後の meta を上書きしないよう、先に drain する
    if (live) await this.recordWrites.drain(live);
    // drain 中の setNotify / setTitle / setPinned を落とさないよう、最新の meta から組み立てる
    const current = live?.meta ?? this.descriptors.get(id) ?? meta;
    if (current.handoffCleanup) throw httpError(409, HANDOFF_CLEANUP_PENDING_MESSAGE);
    if (current.historyCleanup) throw httpError(409, HISTORY_CLEANUP_PENDING_MESSAGE);

    // 引き継ぎ先エージェント。省略時は保存済みスナップショットを維持 (削除済みでも引き継ぎ可)。
    // 指定時は同 id でも解決し直して定義更新を反映し、未知 / 削除済みは 400 (UI の「現在」は省略する)
    const resolved = options.agentId === undefined ? undefined : resolveAgentSkills(this.catalog, options.agentId);
    const agentId = resolved?.agentInfo.id ?? current.agentId;
    const agentInfo = resolved?.agentInfo ?? current.agent;
    const promptSnapshot = resolved?.promptSnapshot ?? current.promptSnapshot;

    const operationId = generateHandoffOperationId();
    const at = Date.now();
    const prepared = memo
      ? await prepareHandoffMemo(files, {
          id,
          title: current.title,
          fromAgent: current.agent.name,
          toAgent: agentInfo.name,
          operationId,
          at,
          masker: this.masker,
          moving,
          fromWorkdir,
          toWorkdir,
        })
      : undefined;

    const updated: SessionMeta = {
      ...current,
      spaceId: target,
      lastUsedAt: at,
      messageCount: 0,
      agentId,
      agent: agentInfo,
      promptSnapshot,
      handoff: { operationId, at, memo: prepared !== undefined, consumed: false } satisfies SessionHandoffRecord,
      handoffCleanup: true,
    };
    const result = await applyHandoffMove(files, this.handoffMovePort(id, live, storeDir), {
      id,
      moving,
      fromWorkdir,
      fromUploads,
      toWorkdir,
      toUploads,
      updated,
      memo: prepared,
      live,
    });
    if (result.kind === "aborted") return undefined;
    if (live) {
      // 確定後の失敗は、応答だけでなく購読中のタブへ resync でも伝える (開けない理由を先に出す)
      if (result.cleanupPending) this.emitResync(live);
      this.closeSubscribers(live);
    }
    return {
      sessionId: id,
      title: updated.title || "無題の会話",
      spaceId: target,
      memo: prepared !== undefined,
      cleanupPending: result.cleanupPending,
    };
  }

  /**
   * 引き継ぎの手順 (`handoff-move`) へ渡す口。private を公開せずに切り出すため、この場の closure にする。
   * `live` は手順の開始時の record で、確定後の片付けで open から外れるまで同じものを指す。
   */
  private handoffMovePort(id: string, live: SessionRecord | undefined, storeDir: string): HandoffMovePort {
    return {
      isAborted: () => this.moveAborted(id),
      saveMeta: async (meta) => {
        await writeSessionMeta(storeDir, meta);
        this.descriptors.set(id, meta);
        if (live) live.meta = meta;
      },
      releaseRecord: async (record) => {
        record.session.dispose?.();
        this.records.delete(id);
        // dispose 後の書込みを drain してから消す (削除後に書き戻されて未送信が復活しないように)
        await this.recordWrites.drain(record);
      },
      deleteMetrics: (sessionId) => this.deleteMetrics(sessionId),
    };
  }

  /** 削除予約 / close を検出する。引き継ぎの手順 (handoff-move) は各 await の後でこれを見てロールバックする */
  private moveAborted(id: string): boolean {
    return this.deleting.has(id) || this.closing;
  }

  /**
   * 履歴だけを破棄し同 ID / URL で空履歴から再開する (行・所属・作業フォルダ / 添付・HANDOFF.md は保持)。
   * 未ロードは SDK を開かず JSONL 設定記録のみ読む。`expectHistoryGeneration` 不一致は 409。
   */
  clearHistory(
    id: string,
    options: { expectHistoryGeneration: string; expectSpaceId: string },
  ): Promise<SessionHistoryClearResponse | undefined> {
    return this.track(() => this.clearHistoryUntracked(id, options));
  }

  private async clearHistoryUntracked(
    id: string,
    { expectHistoryGeneration, expectSpaceId }: { expectHistoryGeneration: string; expectSpaceId: string },
  ): Promise<SessionHistoryClearResponse | undefined> {
    // 先行の load / meta 更新 / ピン更新を待ち、対象 ID 単位でクリアを予約する (move と同じ lifecycle)
    const operation = (async () => {
      for (const pending of [this.lifecycle.get(id), this.metaUpdates.get(id), this.pinUpdates.get(id)]) {
        if (pending) await pending.catch(() => {});
      }
      return this.clearSessionHistory(id, expectHistoryGeneration, expectSpaceId);
    })();
    const settled = operation.then(
      () => {},
      () => {},
    );
    this.lifecycle.set(id, settled);
    try {
      return await operation;
    } finally {
      if (this.lifecycle.get(id) === settled) this.lifecycle.delete(id);
    }
  }

  private async clearSessionHistory(
    id: string,
    expectHistoryGeneration: string,
    expectSpaceId: string,
  ): Promise<SessionHistoryClearResponse | undefined> {
    if (this.storeError) throw httpError(503, `会話ストアを利用できません: ${this.storeError}`);
    const storeDir = this.storeDir;
    if (!storeDir) throw httpError(503, "会話履歴のクリアには会話ストアが必要です");
    if (this.closing) throw httpError(503, "サーバーを終了しています");
    const live = this.records.get(id);
    const meta = live?.meta ?? this.descriptors.get(id);
    if (!meta) return undefined;
    this.assertHistoryClearable(meta, live, expectHistoryGeneration, expectSpaceId);
    // 未ロードでも SDK セッションや作業フォルダは作らず、JSONL の設定記録と meta だけを照合する
    const restored = live ? this.effectiveInputsOf(live) : await this.clearedInputsOf(meta);
    const port = this.historyClearPort(id, live, storeDir);
    // 確定: 書込みを止めて drain し、最新の meta で組み直してから書く
    let newerAgent: ReturnType<typeof resolveAgentSkills> | undefined;
    const confirmed = await confirmHistoryClear(port, {
      live,
      buildMeta: (current) => {
        this.assertHistoryClearable(current, live, expectHistoryGeneration, expectSpaceId);
        const inputs = live ? this.effectiveInputsOf(live) : restored;
        newerAgent = this.newerAgentOf(current);
        // 空の会話でも、定義が古ければ反映のために確定する
        if (!newerAgent && !this.hasHistoryToClear(current, live)) return undefined;
        return clearedSessionMeta(current, inputs, randomBytes(4).toString("hex"), newerAgent);
      },
    });
    if (confirmed.kind === "missing") return undefined;
    if (confirmed.kind === "unchanged") {
      // 現世代で消すものが無い。新しい世代も作らず、クライアントに自動再試行をさせない
      return {
        sessionId: id,
        title: confirmed.meta.title || NO_UNTITLED_TITLE,
        historyGeneration: confirmed.meta.historyGeneration ?? "",
        changed: false,
      };
    }
    // 配信: 確定値を live な record へ反映し、旧世代の要約を取り消してから resync する
    if (live) {
      live.title = confirmed.meta.title;
      live.titleOrigin = confirmed.meta.titleOrigin ?? "auto";
      delete live.titleAttempt;
      delete live.titleRequest;
      // 旧世代の AI 要約は取り消す (以後の結果・使用量は適用しない)
      this.titleProgress.cancel(live);
      if (newerAgent) this.adoptAgentSnapshot(live, newerAgent);
      this.emitHistoryCleared(live, confirmed.meta);
    }
    // 片付け: dispose して書込みを止め、旧履歴と実測を消して片付けの印を落とす
    const cleanupPending = await cleanupHistoryClear({ storeDir }, port, { id, live, meta: confirmed.meta });
    if (live) this.closeSubscribers(live);
    return {
      sessionId: id,
      title: confirmed.meta.title || NO_UNTITLED_TITLE,
      historyGeneration: confirmed.meta.historyGeneration ?? "",
      changed: true,
      cleanupPending,
    };
  }

  /**
   * 履歴クリアの手順 (`history-clear`) へ渡す口。private を公開せずに切り出すため、この場の closure にする。
   * `live` は手順の開始時の record で、確定後の片付けで open から外れるまで同じものを指す。
   */
  private historyClearPort(id: string, live: SessionRecord | undefined, storeDir: string): HistoryClearPort {
    return {
      holdWrites: (record) => {
        record.clearingHistory = true;
      },
      releaseWrites: (record) => {
        record.clearingHistory = false;
      },
      drainWrites: async (record) => {
        await this.recordWrites.drain(record);
      },
      currentMeta: () => live?.meta ?? this.descriptors.get(id),
      saveMeta: async (next) => {
        await writeSessionMeta(storeDir, next);
        this.descriptors.set(id, next);
        if (live) live.meta = next;
      },
      releaseRecord: async (record) => {
        // dispose の失敗で record を残すと、確定済みのまま操作できない状態になるため先に外す
        try {
          record.session.dispose?.();
        } catch {
          // 購読と書込みは下の drain と close で閉じる
        }
        this.records.delete(id);
        await this.recordWrites.drain(record);
      },
      deleteMetrics: (sessionId) => this.deleteMetrics(sessionId),
    };
  }

  /** クリアを受け付けてよいか。busy / 片付け中 / 履歴世代の不一致は副作用の前に 409 にする */
  private assertHistoryClearable(
    meta: SessionMeta,
    live: SessionRecord | undefined,
    expectHistoryGeneration: string,
    expectSpaceId: string,
  ): void {
    // 待機の後に引っ越しが確定していたら、移動先の会話へクリアを効かせない (fork と同じ 404)
    if ((meta.spaceId ?? "default") !== expectSpaceId) throw httpError(404, "Session not found");
    if (this.closing) throw httpError(503, "サーバーを終了しています");
    if (this.deleting.has(meta.id)) throw httpError(409, "会話が削除されているため履歴を消せません");
    if (meta.handoffCleanup) throw httpError(409, HANDOFF_CLEANUP_PENDING_MESSAGE);
    if (meta.historyCleanup) throw httpError(409, HISTORY_CLEANUP_PENDING_MESSAGE);
    if (live) {
      const awaiting = [...live.questions.values()].some((pending) => !pending.settled);
      if (this.isBusy(live) || live.session.isStreaming || live.changingSettings || live.stopping || awaiting) {
        throw httpError(409, "実行中・回答待ち・キュー待ち・圧縮中・設定変更中・停止処理中の会話は履歴を消せません");
      }
    }
    if ((meta.historyGeneration ?? "") !== expectHistoryGeneration) throw httpError(409, HISTORY_CHANGED_MESSAGE);
  }

  /** live な会話の実効モデル / Effort。履歴を消す前に meta へ保存する */
  private effectiveInputsOf(record: SessionRecord): { model?: string; thinkingLevel?: string } {
    const model = modelLabel(record.session.model);
    return {
      ...(model ? { model } : {}),
      ...(record.session.thinkingLevel ? { thinkingLevel: record.session.thinkingLevel } : {}),
    };
  }

  /**
   * 未ロードの会話で、履歴の変更記録と meta を現行の復元規則で照合した設定。SDK セッションと作業フォルダは
   * 作らない。JSONL が破損していれば、meta だけでは後から行われた変更を確かめられないため 409 にする。
   */
  private async clearedInputsOf(meta: SessionMeta): Promise<{ model?: string; thinkingLevel?: string }> {
    const { parsed } = await readSessionFile(this.storeDir as string, meta.id);
    if (parsed.kind === "damaged") {
      throw httpError(
        409,
        `保存された会話を読めないため履歴を消せません (${parsed.reason})。復旧してから、もう一度お試しください`,
      );
    }
    const restored = this.restoreInputs(meta, parsed.kind === "ok" ? parsed.entries : []);
    const model = modelLabel(restored.model);
    return {
      ...(model ? { model } : {}),
      ...(restored.thinkingLevel ? { thinkingLevel: restored.thinkingLevel } : {}),
    };
  }

  /** 現世代で消すものが残っているか。空の会話と、手動タイトルだけの会話は変更なしとして扱う */
  private hasHistoryToClear(meta: SessionMeta, live: SessionRecord | undefined): boolean {
    // 未使用の参照チップもクリアで解除する対象 (履歴が無くてもチップは消す)
    if (meta.handoff && !meta.handoff.consumed) return true;
    if (live) {
      return (
        live.session.messages.length > 0 ||
        entriesOf(live.session).some((entry) => entry.type === "message") ||
        live.unsentSends.length > 0 ||
        live.titleRequest !== undefined ||
        live.titleAttempt !== undefined ||
        (live.titleOrigin !== "manual" && live.title !== "")
      );
    }
    if (this.storeDir && readSessionSends(this.storeDir, meta.id).unsent.length > 0) return true;
    return (
      meta.messageCount > 0 ||
      meta.titleRequest !== undefined ||
      meta.titleAttempt !== undefined ||
      (titleOriginOf(meta) !== "manual" && meta.title !== "")
    );
  }

  /** クリアを購読中のタブへ配る。旧メッセージを載せず、新しい履歴世代と空の履歴だけを伝える */
  private emitHistoryCleared(record: SessionRecord, meta: SessionMeta): void {
    const payload = this.payload(record);
    const cleared: SessionPayload = {
      ...payload,
      title: meta.title,
      historyGeneration: meta.historyGeneration ?? "",
      status: "idle",
      lastSeq: record.seq + 1,
      queueDepth: 0,
      pendingSends: [],
      run: null,
      messages: [],
      compactions: [],
    };
    // 旧履歴から作った値は載せない (履歴はクリア後に取り直す)
    delete cleared.assistantMeta;
    delete cleared.context;
    delete cleared.plan;
    this.emit(record, "resync", cleared);
  }

  /**
   * 会話を分岐する。`forkUntracked` の先頭 (最初の await 前) で末尾 entry を境界として固定し、そこまでを複製する。
   * 子は独立した会話で、親の meta / 履歴 / 未送信 / タイトル / ピン / 通知は変えない。
   */
  fork(parent: SessionRecord, options: { agentId?: string } = {}): Promise<SessionRecord> {
    return this.track(() => this.forkUntracked(parent, options));
  }

  private async forkUntracked(parent: SessionRecord, { agentId }: { agentId?: string }): Promise<SessionRecord> {
    const storeDir = this.storeDir;
    if (this.storeError) throw httpError(503, `会話ストアを利用できません: ${this.storeError}`);
    if (!storeDir) throw httpError(503, "会話の分岐には会話ストアが必要です");
    const pi = this.pi;
    if (!pi) throw httpError(503, "ランタイムを利用できません");
    if (this.closing) throw httpError(503, "サーバーを終了しています");
    const meta = parent.meta;
    this.assertRecordLive(parent);
    if (meta.handoffCleanup) throw httpError(409, HANDOFF_CLEANUP_PENDING_MESSAGE);
    // busy は引き継ぎと同じ条件。境界より後に受付された送信を子へ含めないため、ここで断る
    if (this.isBusy(parent) || parent.session.isStreaming || parent.changingSettings || parent.stopping) {
      throw httpError(409, "実行中・キュー中・圧縮中・設定変更中の会話は分岐できません");
    }
    // ここで境界を固定する。送信ルートはスキル展開を await してから postMessage するため、
    // lifecycle を押さえるだけでは境界を保証できない
    const boundaryId = lastEntryId(entriesOf(parent.session));
    const spaceId = meta.spaceId ?? "default";
    // 同じスペースの削除が、書込み中の子と親を見落とさないよう完了まで待たせる (操作単位で登録する)
    let settle: () => void = () => {};
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const pending: PendingMove = { spaceId, settled };
    this.pendingMoves.add(pending);
    this.lifecycle.set(parent.id, settled);
    try {
      return await this.forkSession(parent, boundaryId, spaceId, { agentId });
    } finally {
      this.pendingMoves.delete(pending);
      if (this.lifecycle.get(parent.id) === settled) this.lifecycle.delete(parent.id);
      settle();
    }
  }

  private async forkSession(
    parent: SessionRecord,
    boundaryId: string | undefined,
    spaceId: string,
    { agentId }: { agentId?: string },
  ): Promise<SessionRecord> {
    const storeDir = this.storeDir as string;
    const meta = parent.meta;
    // 「指定なし」は保存済みのスナップショットを維持する (カタログから消えていても分岐できる)。
    // 「指定あり」は引き継ぎと同じく現在の定義から作り直す
    const resolved = agentId === undefined ? undefined : resolveAgentSkills(this.catalog, agentId);
    const placement = this.placementOf(meta);
    const files: ForkSessionFiles = { storeDir, rootCwd: this.rootCwd };
    const port = this.forkSessionPort(parent.id);
    const legacyAgent = legacyAssistantAgentOf(parent);
    const legacyReplies =
      legacyAgent === undefined
        ? undefined
        : {
            agent: legacyAgent,
            entryIds: new Set(
              branchEntriesOf(parent.session).flatMap((entry) =>
                entry.message?.role === "assistant" && typeof entry.id === "string" ? [entry.id] : [],
              ),
            ),
          };
    await this.requireForkSandbox();
    // 確定前: 親の作業フォルダの確認・破損の検証・親の保存・境界までの切り出し
    const entries = await copyForkEntries(files, port, {
      parent,
      workdir: placement.workdir,
      boundaryId,
      legacyReplies,
    });

    const childId = generateSessionId(storeDir);
    const now = Date.now();
    // persist が parent.meta を差し替え AI 要約予約が titleAttempt を先行更新するため、保存列待ち後の最新値を読む。
    // 先頭で捕まえた meta を複製すると、親が pending でも子が未試行になって二重に要約し直す
    const current = parent.meta;
    const source = this.placementOf(current);
    const childWorkdir = this.scratchOf(childId, spaceId);
    const childUploads = sessionUploadsRel(childId, spaceId);
    const childMeta = forkedSessionMeta(current, {
      id: childId,
      at: now,
      spaceId,
      parent: {
        id: parent.id,
        title: parent.title,
        titleOrigin: parent.titleOrigin,
        titleAttempt: parent.titleAttempt,
        titleRequest: parent.titleRequest,
      },
      model: modelLabel(parent.session.model),
      thinkingLevel: parent.session.thinkingLevel,
      agent: resolved ? { agentInfo: resolved.agentInfo, promptSnapshot: resolved.promptSnapshot } : undefined,
    });
    const copied: string[] = [];
    try {
      // 子は親の作業フォルダと添付を複製して独立した環境を持つ。添付が無い会話では 404 をコピーなしとして扱う
      try {
        await this.copyForkDirectory(source.workdir, childWorkdir);
        copied.push(childWorkdir);
      } catch (error) {
        if (error instanceof SandboxRequestError && error.status === 404) {
          throw httpError(409, FORK_SOURCE_WORKDIR_MISSING_MESSAGE);
        }
        throw error;
      }
      if (port.isAborted()) throw httpError(404, "Session not found");
      try {
        await this.copyForkDirectory(source.uploads, childUploads);
        copied.push(childUploads);
      } catch (error) {
        if (!(error instanceof SandboxRequestError && error.status === 404)) throw error;
      }
      if (port.isAborted()) throw httpError(404, "Session not found");
      // 確定: 子の store を書き、一覧へ入れる
      const childEntries = rewriteForkedEntryPaths(entries, [
        { from: workspaceAbs(this.rootCwd, source.workdir), to: workspaceAbs(this.rootCwd, childWorkdir) },
        { from: workspaceAbs(this.rootCwd, source.uploads), to: workspaceAbs(this.rootCwd, childUploads) },
      ]);
      await writeForkedSession(files, port, {
        id: childId,
        parentId: parent.id,
        meta: childMeta,
        entries: childEntries,
        workdir: childWorkdir,
      });
    } catch (error) {
      await this.removeForkCopies(copied);
      throw error;
    }
    try {
      // 配信: 子を open して返す
      const child = await this.resolve(childId);
      if (!child) {
        throw this.closing
          ? httpError(503, "サーバーを終了しています")
          : httpError(409, "分岐先の会話を作成できませんでした");
      }
      return child;
    } catch (error) {
      // 子の load が失敗した / load 中に DELETE された場合も、store だけの半端な子を残さない
      await discardForkedSession(files, port, childId).catch(() => {});
      await this.removeForkCopies(copied);
      throw error;
    }
  }

  /**
   * 分岐の手順 (`fork-session`) へ渡す口。private を公開せずに切り出すため、この場の closure にする。
   * 確定より前の各段の後で親の削除予約 / close を見るため、親の id を受け取る。
   */
  private forkSessionPort(parentId: string): ForkSessionPort {
    return {
      isAborted: () => this.moveAborted(parentId),
      requireParentWorkdir: (workdir) => this.requireForkSourceWorkdir(workdir),
      saveParent: (record) => this.persist(record),
      flushParent: (record) => this.flush(record),
      copyMetrics: (fromId, toId, runIds) => this.copyMetrics(fromId, toId, runIds),
      deleteMetrics: (sessionId) => this.deleteMetrics(sessionId),
      registerChild: (id, next) => {
        this.descriptors.set(id, next);
      },
      releaseChild: (id) => {
        const record = this.records.get(id);
        this.records.delete(id);
        this.descriptors.delete(id);
        record?.session.dispose?.();
        if (record) this.closeSubscribers(record);
      },
    };
  }

  /** 応答と実行の実測を子の session_id へ写す。表示用の値なので失敗しても分岐を止めない */
  private copyMetrics(fromId: string, toId: string, runIds: ReadonlySet<string>): void {
    try {
      for (const row of this.assistantMetrics?.loadAssistantMetrics(fromId) ?? []) {
        this.assistantMetrics?.recordAssistantMetrics({ ...row, sessionId: toId });
      }
      for (const row of this.runMetrics?.loadRunMetrics(fromId) ?? []) {
        // 複製中に親で始まった実行は子の履歴に無い
        if (row.endedAt !== null && runIds.has(row.runId))
          this.runMetrics?.recordRunMetrics({ ...row, sessionId: toId, copied: true });
      }
    } catch (error) {
      console.warn(`[u7agent] metrics copy failed: ${this.masker.mask(messageFor(error))}`);
    }
  }

  /** 購読中の SSE を閉じる (移動は削除ではないためイベントは送らない。クライアントは一覧を取り直す) */
  private closeSubscribers(record: SessionRecord): void {
    const subscribers = [...record.subscribers];
    record.subscribers.clear();
    for (const subscriber of subscribers) {
      try {
        subscriber.close?.();
      } catch {
        // すでに切断済みの購読者
      }
    }
  }

  private notifyDeleted(record: SessionRecord): void {
    const subscribers = [...record.subscribers];
    for (const subscriber of subscribers) {
      try {
        subscriber.send({
          seq: record.seq + 1,
          type: "session_deleted",
          data: { sessionId: record.id },
          at: Date.now(),
        });
      } catch {
        // すでに切断済みの購読者
      }
    }
    this.closeSubscribers(record);
  }

  /**
   * meta と JSONL の書込みを直列化する。失敗は record.persistError に残す (in-memory の実行は止めない)。
   * `jsonl: false` は履歴が変わっていない呼び出し用 (meta だけを書く)。
   */
  persist(
    record: SessionRecord,
    { jsonl = true, change }: { jsonl?: boolean; change?: PersistChange } = {},
  ): Promise<string | undefined> {
    return this.recordWrites.persist(record, { jsonl, change });
  }

  async flush(record: SessionRecord): Promise<boolean> {
    return this.recordWrites.flush(record);
  }

  async sweep(): Promise<void> {
    if (this.sweeping || this.closing) return;
    this.sweeping = true;
    try {
      const cutoff = Date.now() - SESSION_TTL_MS;
      // 破棄中に records を変更するため、走査対象は先に固める
      for (const [id, record] of Array.from(this.records)) {
        if (
          this.isBusy(record) ||
          record.titleTask !== undefined ||
          record.subscribers.size > 0 ||
          record.changingSettings
        )
          continue;
        if (this.deleting.has(id) || this.lifecycle.has(id) || this.metaUpdates.has(id) || this.pinUpdates.has(id))
          continue;
        if (record.lastUsedAt >= cutoff) continue;
        // 終了直後は実行状況の行として残す (この間だけは lastUsedAt が古くても sweep しない)
        if (record.run?.endedAt !== undefined && Date.now() - record.run.endedAt <= FINISHED_RETENTION_MS) continue;
        const promise = (async () => {
          // 最終保存を試み、成功したときだけメモリから外す (失敗は次の sweep で再試行する)。
          // sends だけ失敗していても外さない (未送信の本文と再試行元を失わない)
          await this.persist(record);
          await this.flush(record);
          if (record.persistError || record.writer?.error || record.sendsError) return;
          record.session.dispose?.();
          this.records.delete(id);
          // dispose / sweep は会話の削除ではないが、メモリから外した承認を残すと次のロードで効き続ける
          this.networkAccess.revoke(id);
          this.networkAccess.clearDenials(id);
          this.publishDenials.clear(id);
          this.inputGenerations.delete(id);
        })();
        this.lifecycle.set(id, promise);
        try {
          await promise;
        } finally {
          if (this.lifecycle.get(id) === promise) this.lifecycle.delete(id);
        }
      }
    } finally {
      this.sweeping = false;
    }
  }

  /** health 用のストア状態。dirty は保存に失敗している live セッション数 */
  status(): { path: string | null; ok: boolean; error?: string; dirty: number } {
    const dirty = Array.from(this.records.values()).filter(
      (record) => record.persistError || record.writer?.error || record.sendsError,
    ).length;
    return {
      path: this.storeDir,
      ok: !this.storeError && !this.closing,
      ...(this.storeError ? { error: this.storeError } : {}),
      dirty,
    };
  }

  /** store の準備失敗を共有する (bootstrap の init 失敗・設定エラー) */
  markStoreUnavailable(error: string): void {
    this.storeError = error;
  }

  async close(): Promise<void> {
    this.closing = true;
    clearInterval(this.sweeper);
    await Promise.allSettled(Array.from(this.metaUpdates.values()));
    await Promise.allSettled(Array.from(this.pinUpdates.values()));
    await Promise.allSettled(Array.from(this.lifecycle.values()));
    for (const record of Array.from(this.records.values())) {
      // 先に task を持ち、abort の後にその settle を待つ (closing でも保存は行われ、終端配信と pump だけ止まる)
      const compaction = record.compactionTask;
      this.cancelQuestions(record);
      this.networkAccess.revoke(record.id);
      // 進行中のタイトル要約も外部呼び出しを止める (結果は次の起動へ持ち越さない)
      this.titleProgress.cancel(record);
      if (this.isBusy(record)) await record.session.abort().catch(() => {});
      await compaction?.catch(() => {});
      await this.flush(record);
      record.session.dispose?.();
    }
    this.records.clear();
  }

  /** バックグラウンドランを開始する (呼び出し側はセッションが idle であることを保証する)。 */
  startRun(
    record: SessionRecord,
    text: string,
    sendId: string,
    { runId, sentAt, source }: { runId?: string; sentAt?: number; source?: MessageSource } = {},
  ): RunState {
    // 配信は run を立てた後にする (先に配ると、受理した送信が「未送信」として届く)
    const redefined = this.applyModelDefinition(record);
    const { session } = record;
    const run: RunState = {
      id: runId ?? randomBytes(8).toString("hex"),
      initialSendId: sendId,
      ...(source === undefined ? {} : { initialSource: source }),
      // ログ・SSE 用に保持するプロンプトはマスクする (モデルへ渡す text はユーザー入力そのまま)。
      prompt: this.masker.mask(text),
      status: "running",
      startedAt: Date.now(),
      endedAt: undefined,
      error: undefined,
      errorCode: undefined,
      totalRetryCount: 0,
    };
    record.run = run;
    // 実行を開始した送信を控える (所要時間と結末はこの送信の item にだけ写す)
    record.runInitialSends.set(run.id, sendId);
    const acceptedAt = sentAt ?? run.startedAt;
    this.recordRunMetrics(record, run, acceptedAt);
    this.assignSendRun(record, sendId, run.id);
    record.tools = new Map();
    // 質問の待機も run と同じ寿命。前の run の tombstone (回答済み) を次の run へ持ち越さない
    record.questions = new Map();
    record.lastUsedAt = Date.now();
    this.emit(record, "run_start", {
      runId: run.id,
      initialSendId: run.initialSendId,
      ...maskedSource(run.initialSource, this.masker),
      prompt: run.prompt,
      startedAt: run.startedAt,
    });
    if (redefined) this.emitResync(record);

    let finished = false;

    /** run.retry のスナップショットを SSE へ配る。run はこのランを閉じるまで差し替わらない */
    const emitRetry = (): void => {
      this.emit(record, "run_retry", {
        retry: run.retry ? { ...run.retry } : null,
        totalRetryCount: run.totalRetryCount,
        serverNow: Date.now(),
      });
    };

    const finish = ({ error, stopped = false }: RunSettlement = {}): void => {
      if (finished) return;
      finished = true;

      // listener 例外 / prompt() reject で終わる経路も含めて、未 settle の待機を必ず取り消す
      this.cancelQuestions(record);

      // 保留中の差分・最終テキスト・送信メッセージ待ちの resync は run_end より先に配る
      bridge.finalize();

      // 待機中の中止は aborted の assistant が投影に残らないため、stop の要求を停止の正とする
      const wasStopped = stopped || run.stopRequested === true;
      run.status = wasStopped ? "stopped" : error ? "error" : "completed";
      const endedAt = Date.now();
      run.endedAt = endedAt;
      // ラン全体の所要時間と結末を run id で控える (履歴の user item とライブのバブルがここを正にする)。
      // 非終端の値を控えに残さないよう、終端の 3 値へ narrow してから入れる
      const outcome = RunOutcomeSchema.safeParse(run.status);
      const durationMs = runDurationMs({ startedAt: run.startedAt, endedAt, tools: record.tools.values() });
      if (outcome.success) {
        record.runOutcomes.set(run.id, { durationMs, outcome: outcome.data });
        this.recordRunMetrics(record, run, acceptedAt, {
          endedAt,
          waitMs: askUserWaitTotalMs(record.tools.values(), endedAt),
          outcome: outcome.data,
        });
      }
      // アクティブな再試行は終了で消す。累計は結果表示のため残す
      delete run.retry;
      if (error) run.error = this.masker.mask(composeRunError(error, run.totalRetryCount));
      // 分類コードは最終失敗のときだけ公開する。停止要求と例外が同時なら status は stopped で、
      // クライアントに再実行カードを出させない (run.error は残す)
      if (run.status === "error" && error) run.errorCode = error.code;
      // 一覧 API / meta と同じ表示メッセージ数。ここを SDK の現行文脈だけの件数 (リセットより前を含まない) へ
      // 戻すと同名フィールドの定義が 2 つに戻る
      const messageCount = historyMessageCount(session, workspaceAbs(this.rootCwd, record.workdir));
      const historyTail = historyTailOf(session);
      this.emit(record, "run_end", {
        runId: run.id,
        status: run.status,
        // 完了の合計時間。キュー待ちと回答待ち (ask_user の実行区間) は含めず、実際に走ったぶんだけを測る
        durationMs,
        error: run.error,
        errorCode: run.errorCode,
        messageCount,
        ...(historyTail !== undefined ? { historyTail } : {}),
        queueDepth: record.queue.length,
        totalRetryCount: run.totalRetryCount,
        // SDK は message_end をリスナーへ配ってから履歴へ入れるため、usage イベントの context は
        // 直前の応答までの値になる (compaction 直後は不明値のまま)。ここでは履歴反映済みの値を配る。
        context: contextUsageOf(session),
      });
      // 最後の assistant entry を取りこぼさないよう、ラン終了時に必ず保存する
      void this.persist(record).then((failure) => {
        // 保存が済んだ / 失敗した注入済みの送信は、実行中ではなく未送信として扱う
        record.injectedSends.clear();
        if (this.records.get(record.id) !== record) return;
        // この実行の送信が保存されていない (認証エラー等で user entry を残さなかった) ときだけ、
        // 未送信の表示を購読者へ揃える。別の実行の待機は `queued` が既に配っている
        if (failure || record.unsentSends.some((item) => item.sendId === run.initialSendId || item.runId === run.id)) {
          this.emitResync(record);
        }
      });

      // 送信は fire-and-forget。run_end の記録・persist・キューの pump を待たせない
      this.notifyCompleted(record, run, bridge.settledAssistantText(), durationMs);
      // タイトルの AI 要約は補助呼び出しで、本文の完了・保存・次の送信を待たせない
      // 全削除の最中は、消す会話のために補助モデルを呼ばない
      if (!this.resetting)
        void this.titleProgress.summarize(record, run, bridge.settledAssistantText()).catch(() => {});

      // 受付処理中の steering が終端後に実キューへ残らないよう、回収を待ってから次を開始する
      void this.recoverSteeringAtFinish(record)
        .catch(() => {})
        .finally(() => {
          if (this.records.get(record.id) !== record) return;
          if (record.stopping || record.queue.length === 0) return;
          setTimeout(() => this.pump(record), QUEUE_DELAY_MS).unref?.();
        });
    };

    const { id: agentId, name: agentName } = record.agent;
    const assistantAgent = { id: agentId, name: agentName };
    const bridge = createRunEventBridge({
      session,
      runId: run.id,
      masker: this.masker,
      // 履歴側と同じ絶対 cwd。root 相対と絶対を混ぜると解決結果が経路でずれる
      cwd: workspaceAbs(this.rootCwd, record.workdir),
      tools: record.tools,
      toolTimings: record.toolTimings,
      messageMetrics: record.messageMetrics,
      compactionMeta: record.compactionMeta,
      // 承認カードを出さない呼び出し (拒否済み・接続先不明など) は、ライブでも質問を投影しない
      hidesQuestions: (toolName, args) =>
        toolName === REQUEST_NETWORK_ACCESS_TOOL_NAME && !this.showsNetworkAccessCard(record.id, args),
      emit: (type, data) => this.emit(record, type, data),
      // 遅延した resync (context_edit の microtask) が次のランへ漏れないよう、ラン ID を確認してから配る
      emitResync: (reason) => {
        if (record.run === run && run.status === "running") this.emitResync(record, reason);
      },
      // SDK は listener 通知の後に entry を append する。1 拍置いてから読む (保存点の順序テストあり)
      onPersist: () => queueMicrotask(() => void this.persist(record)),
      onAssistantMessage: (message, assistantId) => {
        record.assistantMessageIds.set(message, assistantId);
        record.assistantMessageAgents.set(message, assistantAgent);
      },
      onAssistantMetrics: (message, assistantId, metrics) => {
        this.queueAssistantMetrics(record, assistantId, message, metrics);
      },
      // 履歴 item に送信ID / 実行ID を写すための控え。SDK は listener の後に entry を append するが、
      // entry と session.messages は同じメッセージ参照を共有するので、投影時に参照で引ける
      onPromptMessage: (message) => this.noteUserInjected(record, run, message),
      onRetryScheduled: ({ attempt, maxAttempts, delayMs, errorMessage }) => {
        run.totalRetryCount += 1;
        const reason = classifyRunError(errorMessage)?.code ?? "unknown";
        run.retry = {
          phase: "waiting",
          attempt,
          maxAttempts,
          retryAt: Date.now() + Math.max(0, delayMs),
          reason,
        };
        emitRetry();
        this.emit(record, "status", {
          state: "retry",
          text: retryWaitingText(reason, attempt, maxAttempts, delayMs),
        });
      },
      onRetryAttemptStart: () => {
        if (!run.retry) return;
        run.retry = {
          phase: "retrying",
          attempt: run.retry.attempt,
          maxAttempts: run.retry.maxAttempts,
          reason: run.retry.reason,
        };
        emitRetry();
        this.emit(record, "status", {
          state: "retry",
          text: `再実行中（${run.retry.attempt}/${run.retry.maxAttempts}）`,
        });
      },
      onRetryEnd: () => {
        if (!run.retry) return;
        delete run.retry;
        emitRetry();
      },
      onSettled: (outcome) => finish(outcome),
    });

    const unsubscribe = session.subscribe(bridge.listener);
    // resync / 再購読の直前の保留配信を止めるため、run から controller を引けるようにする
    run.cancelThinking = bridge.cancelPendingThinking;
    session
      .prompt(text)
      .then(() => {
        // agent_settled は prompt() の解決より先に届くはずで、これはその保険。
        if (!finished) finish();
        unsubscribe();
      })
      .catch((error) => {
        if (!finished) finish({ error: classifyRunError(error) });
        unsubscribe();
      });

    return run;
  }

  manualSummarizeTitle(record: SessionRecord): Promise<{ title: string; titleSummary: SessionTitleSummary }> {
    this.assertNotResetting();
    return this.titleProgress.summarizeManually(record);
  }

  /** 未開始 / 進行中の AI 要約を取り消す (設定を Off にしたとき)。予約済みの試行は残す */
  cancelTitleSummaries(): void {
    this.titleProgress.cancelAll(this.records.values());
  }

  /**
   * 完了通知 (fire-and-forget で失敗してもラン記録へ影響させない)。送信可否は finish 時点で決める。
   * 前の応答を再送しないよう、本文はこのランで確定したものだけを使う。
   */
  private notifyCompleted(record: SessionRecord, run: RunState, body: string | undefined, durationMs: number): void {
    if (!this.notifications || run.status !== "completed" || !record.notify) return;
    if (!body?.trim()) return;
    this.notifications.notifySession({
      sessionId: record.id,
      spaceId: record.meta.spaceId,
      title: record.title,
      agentName: record.agent.name,
      body,
      durationMs,
      toolCalls: record.tools.size,
    });
  }

  /**
   * 質問・承認の通知。未 settle の待機が 0 -> 1 になる瞬間に 1 通だけ送り、登録と回答を待たせない。
   * 本文の有無は会話の通知 (`notify`) で決め、並行する 2 件目の呼び出しでは送らない (集約はしない)。
   */
  private notifyQuestion(record: SessionRecord, questions: AskUserQuestion[], kind: PendingQuestionKind): void {
    if (!this.notifications) return;
    const first = questions[0];
    if (!first) return;
    this.notifications.notifyQuestion({
      sessionId: record.id,
      spaceId: record.meta.spaceId,
      title: record.title,
      agentName: record.agent.name,
      kind,
      questionCount: questions.length,
      ...(record.notify
        ? { question: kind === "network_access" ? networkAccessNotificationText(first) : first.question }
        : {}),
    });
  }

  pump(record: SessionRecord): void {
    // close / 停止中は新しい run を始めない (停止後は手動の再送に任せる)
    if (this.closing || record.stopping || this.deleting.has(record.id) || this.records.get(record.id) !== record) {
      return;
    }
    // 圧縮の終端処理が done してから呼ばれる (圧縮中はキューを進めない)
    if (record.compacting) return;
    if (record.queue.length === 0) return;
    // 受付処理中の steering が終わるとき、SDK の実キューへ同じ入力を残さないよう開始を待つ
    if (record.steerTask !== undefined) return;
    // 取消中は実キューの操作が終わるまで次の実行を始めない (取消した入力を次で開始しない)
    if (record.cancelling > 0) return;
    if (record.queue[0].handedOff === true || record.queue[0].steered === true) return;
    if (this.runInProgress(record)) return;
    const next = record.queue.shift();
    if (next === undefined) return;
    record.lastUsedAt = Date.now();
    this.startRun(record, next.text, next.sendId, { sentAt: next.at, source: next.source });
  }

  emit<T extends SSEEventType>(record: SessionRecord, type: T, data: SSEEventData[T]): EventEntry {
    record.seq += 1;
    const entry = { seq: record.seq, type, data, at: Date.now() } as EventEntry;
    record.events.push(entry);
    if (record.events.length > MAX_EVENT_LOG) {
      record.events.splice(0, record.events.length - MAX_EVENT_LOG);
    }
    // 送信中に購読を解除した相手には送らない (Set の反復は削除に強い)
    for (const subscriber of record.subscribers) {
      try {
        subscriber.send(entry);
      } catch {
        record.subscribers.delete(subscriber);
      }
    }
    return entry;
  }
}

export { computeMessageMetrics } from "./run-events";
export type {
  PiCompactionResult,
  PiRuntimeLike,
  PiSessionEntryLike,
  PiSessionEvent,
  PiSessionEventListener,
  PiSessionLike,
} from "./pi-runtime";
export type {
  CompactionMeta,
  CreateSessionOptions,
  PostMessageResultInternal,
  RunState,
  SessionDescriptor,
  SessionRecord,
  SessionSubscriber,
  UpdateSessionSettingsInput,
} from "./session-record";

/** 互換用の再エクスポート (pi ランタイムの実装として使える) */
export type PiRuntime = PiBff;
