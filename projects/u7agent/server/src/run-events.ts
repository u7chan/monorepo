/**
 * ラン 1 回ぶんの pi イベント → SSE 変換 (run / queue / subscriber 寿命は SessionStore)。
 * SDK がメッセージ完了時刻を持たないため、応答時間はイベント到着時刻で測る。
 */
import { recordCompactionOutcome } from "./compaction-view";
import { classifyRunError, type RunErrorClassification } from "./error-classify";
import { INVESTIGATE_TOOL_NAME } from "./investigate-tool";
import { createLiveThinking } from "./live-thinking";
import type { PiSessionEventListener, PiSessionLike, PiSessionMessageLike } from "./pi-runtime";
import { assistantModelLabel, contextUsageOf, lastAssistantMessage, parseUsage } from "./pi-runtime";
import { githubCommentOf } from "./github-comment-card";
import { githubIssueOf } from "./github-issue-card";
import { githubReviewOf } from "./github-review-card";
import { githubPullRequestOf } from "./github-pull-request-card";
import { planOf } from "./plan-tool";
import { publishCardOf } from "./publish-approval";
import { createStreamingSecretMasker, type SecretMasker } from "./redact";
import type { CompactionMeta } from "./session-record";
import type { MessageMetrics, ResyncReason, SSEEventData, SSEEventType, ToolCall, ToolTiming } from "./schema";
import {
  classifySkillRead,
  askUserAnswersOf,
  askUserQuestionsOf,
  contentText,
  skillLoadOf,
  toolArgsSummary,
  toolResultSummary,
} from "./session-projection";
import { computeMessageMetrics } from "./message-metrics";

export { computeMessageMetrics };

/** ランの終了理由。run_end の status と error 文言は受け取った側 (SessionStore) が決める */
export interface RunSettlement {
  stopped?: boolean;
  /** 分類済みのエラー (undefined は正常終了) */
  error?: RunErrorClassification;
}

/** auto_retry_start の通知。SessionStore が run.retry と累計を更新する */
export interface RetryScheduledEvent {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  errorMessage: string;
}

export interface RunEventBridgeDeps {
  session: PiSessionLike;
  /** 実行ID。assistant 応答ID の prefix に使う */
  runId: string;
  masker: SecretMasker;
  /** スキル読み込みの判定に使う絶対 session cwd (履歴側の workspaceAbs と同じ値) */
  cwd: string;
  /** 実行中ラン payload.run.toolCalls の実体 */
  tools: Map<string, ToolCall>;
  /** BFF 計測の実行時間を run を跨いで控える (履歴の投影へ写す) */
  toolTimings: Map<string, ToolTiming>;
  /** BFF 計測の応答時間を履歴のメッセージ参照へ結び付ける (同じ参照で引き当てる) */
  messageMetrics: WeakMap<object, MessageMetrics>;
  /** compaction entry に残らない値を entry id で控える */
  compactionMeta: Map<string, CompactionMeta>;
  emit: <T extends SSEEventType>(type: T, data: SSEEventData[T]) => void;
  emitResync: (reason?: ResyncReason) => void;
  /** message_end / compaction_end のたびに呼ぶ。SDK は通知後に entry を append するため、呼び出し側で 1 拍置く */
  onPersist?: () => void;
  /**
   * 送信メッセージ (role user) の message_end。SDK は listener の後に同じ参照を entry へ append するため、
   * 呼び出し側はメッセージの参照を控えて履歴 item の run id に対応付ける
   */
  onPromptMessage?: (message: object) => void;
  /**
   * tool_start でこの呼び出しの質問をカードにしないか。承認ツールは「聞かなかった」ことを結果でしか
   * 判定できないため、実行前の時点でツール本体と同じ判定を渡す
   */
  hidesQuestions?: (toolName: string, args: unknown) => boolean;
  /** assistant の message_end。応答IDを保存注記へ対応付けるために同じ参照を控える */
  onAssistantMessage?: (message: object, assistantId: string) => void;
  /**
   * assistant の message_end で実測を作れたとき。本文の確定 (`onAssistantMessage`) と独立させ、
   * 保存を本文の順序に巻き込まない
   */
  onAssistantMetrics?: (message: PiSessionMessageLike, assistantId: string, metrics: MessageMetrics) => void;
  /** 再試行のスケジュール / 再実行開始 / 解除を run へ反映する */
  onRetryScheduled: (event: RetryScheduledEvent) => void;
  onRetryAttemptStart: () => void;
  onRetryEnd: () => void;
  onSettled: (outcome: RunSettlement) => void;
}

export interface RunEventBridge {
  listener: PiSessionEventListener;
  /** 確定した最終本文との差分と resync を流し、以降のイベントを無視する (run_end を配る前に呼ぶ) */
  finalize: () => void;

  /**
   * thinking 末尾の保留配信を取り消す (resync / 再購読の直前)。masker の保留バッファは残すため、
   * 次の delta はそのまま配れる
   */
  cancelPendingThinking: () => void;

  /**
   * このランで確定した最後の assistant 本文 (mask 済み)。このランで assistant メッセージを観測しなければ
   * undefined を返す (履歴を遡って前のランの本文を拾わない)。finalize の後に呼ぶ。
   */
  settledAssistantText: () => string | undefined;
}

/** thinking phase の活動ラベル。開始 / 再開 / ターン待ちで同じ文言を使う */
const THINKING_PHASE_TEXT = "考え中…";
// 引数を一括で送るプロバイダ (Google 等) の toolcall_delta を逐次配信と区別する下限
const MIN_TOOLCALL_DELTA_SPAN_MS = 10;

export function createRunEventBridge(deps: RunEventBridgeDeps): RunEventBridge {
  const {
    session,
    runId,
    masker,
    cwd,
    tools,
    toolTimings,
    messageMetrics,
    compactionMeta,
    emit,
    emitResync,
    onPersist,
    onPromptMessage,
    hidesQuestions,
    onAssistantMessage,
    onAssistantMetrics,
    onRetryScheduled,
    onRetryAttemptStart,
    onRetryEnd,
    onSettled,
  } = deps;

  let finished = false;
  let currentAssistantText = "";
  // このランで assistant メッセージを観測したか。観測していないランの本文は空として扱う
  // (SDK は assistant を生成せずに agent_settled を配ることがある)。
  let assistantSeen = false;
  // 実行内の assistant 応答ID。delta / ツール / 履歴を同じ応答へ対応付ける
  let assistantSeq = 0;
  let currentAssistantId: string | undefined;
  const nextAssistantId = (): string => `${runId}:${(assistantSeq += 1)}`;
  // このランで message_end を観測した assistant メッセージ。finalize の補完対象をここへ限定する
  // (SDK は失敗試行を context_edit で投影から外すため、投影の最後をそのまま信じると前の応答を再表示する)。
  const observedAssistants = new Set<object>();
  // 応答時間は assistant メッセージごとにリセットする
  let assistantStartedAt: number | undefined;
  let firstTokenAt: number | undefined;
  let firstTokenKind: "text" | "thinking" | "toolcall" | undefined;
  let lastTokenAt: number | undefined;
  const resetTokenTiming = (): void => {
    firstTokenAt = undefined;
    firstTokenKind = undefined;
    lastTokenAt = undefined;
  };
  // 名前や ID だけの空の toolcall_delta など、中身が無い差分では TTFT を確定しない
  const recordTokenDelta = (kind: "text" | "thinking" | "toolcall", delta: string | undefined): void => {
    if (typeof delta !== "string" || delta.length === 0) return;
    const now = Date.now();
    if (firstTokenAt === undefined) {
      firstTokenAt = now;
      firstTokenKind = kind;
    }
    lastTokenAt = now;
  };
  // 本文の書き出しを状態行へ知らせたか。数字は止めない (止めるのは回答待ちの時だけ) ので、
  // ラベルだけをフェーズへ合わせる。ツール実行を挟んだターンでは次の本文で再び知らせる
  let writingNotified = false;
  // 差分はそのまま配信せず、秘密値の前方一致になり得る末尾を保留する (アシスタントメッセージごとに作り直す)。
  let deltaMasker = createStreamingSecretMasker(masker);
  // 送信メッセージの message_end を観測済みか。SDK の prompt() は送信メッセージを組み立てる前に
  // compaction を走らせるため、その時点の resync は送信メッセージを欠いた履歴になる。
  let promptRecorded = false;
  let pendingCompactionResync = false;
  let retryActive = false;
  // live 専用の thinking 末尾。載せる status の文言は phase の status と同じものを使い、
  // 再送でラベルを変えない (docs/api-session-runtime.md)
  let phase: { state: string; text: string } = { state: "", text: "" };
  const liveThinking = createLiveThinking({
    masker,
    emit: (thinking) => {
      // phase が thinking の間だけ載せる。他の phase の status は `thinking` 無しで出す
      if (phase.state !== "thinking") return;
      emit("status", { state: "thinking", text: phase.text, thinking });
    },
  });
  /** phase の status。thinking 以外へ移った時点で tail と保留配信を捨てる */
  const emitStatus = (state: string, text: string): void => {
    phase = { state, text };
    if (state !== "thinking") liveThinking.clear();
    emit("status", { state, text });
  };
  /**
   * thinking 開始 (本文後の再開と `thinking_start` 非配信プロバイダの初回 delta 両方から呼ぶ)。
   * 本文復帰時にもう一度「書き出し」を通知できるよう `writingNotified` も戻す。
   */
  const beginThinking = (): void => {
    const entering = phase.state !== "thinking";
    liveThinking.clear();
    phase = { state: "thinking", text: THINKING_PHASE_TEXT };
    writingNotified = false;
    // 同じ phase の再送では知らせない (読み上げと演出を増やさない)
    if (entering) emit("status", { state: "thinking", text: THINKING_PHASE_TEXT });
  };
  /** compaction_start の到着時刻。compaction_end までの BFF 計測に使う (run の寿命で足りる) */
  let compactionStartedAt: number | undefined;
  /** toolCallId -> tool_execution_start の到着時刻。run の寿命で足りるので session へは残さない */
  const toolStartedAt = new Map<string, number>();

  const pushText = (delta: string): void => {
    if (!delta) return;
    // message_start を観測できないプロバイダでも delta に応答IDを付ける
    currentAssistantId ??= nextAssistantId();
    currentAssistantText += delta;
    emit("text", { delta, assistantId: currentAssistantId });
  };

  /**
   * 最終本文と配信済みの本文を突き合わせ、足りない末尾だけを配る。保留 delta は突き合わせより
   * 先に流さない: 先に流すと秘密値の途中までが確定し、マスク済みの最終本文と先頭一致しなくなる。
   */
  const settleAssistantText = (content: unknown): void => {
    const finalText = masker.mask(contentText(content));
    // 保留分は最終本文が上書きするので、先頭一致するときは捨てる
    const pending = deltaMasker.flush();
    if (finalText.startsWith(currentAssistantText)) {
      pushText(finalText.slice(currentAssistantText.length));
      return;
    }
    // 差分と最終本文が食い違うプロバイダ向けの保険。確定済みの本文は取り消せないので保留分だけで終える
    pushText(pending);
    if (finalText.startsWith(currentAssistantText)) pushText(finalText.slice(currentAssistantText.length));
  };

  /** 失敗試行の一時状態 (保留 delta・本文) を破棄する。SDK の context_edit が投影へ反映された後に呼ぶ */
  const discardAttempt = (): void => {
    currentAssistantText = "";
    deltaMasker = createStreamingSecretMasker(masker);
    assistantStartedAt = undefined;
    resetTokenTiming();
  };

  const finalize = (): void => {
    if (finished) return;
    finished = true;
    // run_end より後に thinking の status を出さない
    liveThinking.clear();

    // 補完対象はこのランで観測し、かつ SDK の最終投影に残っている assistant だけ。
    // 失敗試行 (context_edit で除外) や前のランの本文を、保留 delta の flush で再表示しない。
    const projected = lastAssistantMessage(session);
    if (projected && observedAssistants.has(projected)) {
      // 中断・エラー・正常完了のいずれでも、確定した最終本文との差分だけを配る
      settleAssistantText(projected.content);
    } else {
      discardAttempt();
      assistantSeen = false;
    }

    // 送信メッセージを観測できないままターンが終わった場合の保険 (通常は message_end で配る)
    if (pendingCompactionResync) {
      pendingCompactionResync = false;
      emitResync();
    }
  };

  const listener: PiSessionEventListener = (event) => {
    if (finished) return;
    try {
      // 保存は SDK の append 後に行う必要がある (呼び出し側が microtask で 1 拍置く)
      if (event.type === "message_end" || event.type === "compaction_end") onPersist?.();
      // SDK は prompt メッセージの message_end を配る前に agent state へ入れる。
      // それを待ってから、送信メッセージを欠いたままの resync を配る。
      if (event.type === "message_end" && event.message?.role === "user") {
        promptRecorded = true;
        onPromptMessage?.(event.message);
        if (pendingCompactionResync) {
          pendingCompactionResync = false;
          emitResync();
        }
      }
      switch (event.type) {
        case "agent_start":
          emitStatus("thinking", THINKING_PHASE_TEXT);
          break;
        case "turn_start":
          // 最初のターンは agent_start と同じ文言。ツールを終えた後のモデル待ちで、
          // 終わったツール名を実行中のまま残さない
          if (assistantSeen) emitStatus("thinking", THINKING_PHASE_TEXT);
          break;
        case "message_start":
          if (event.message?.role === "assistant") {
            assistantSeen = true;
            currentAssistantId = nextAssistantId();
            currentAssistantText = "";
            assistantStartedAt = Date.now();
            resetTokenTiming();
            writingNotified = false;
            deltaMasker = createStreamingSecretMasker(masker);
            // 待機が終わって次の試行の本文が始まった時点を再実行の観測点にする (auto_retry_end は使わない)
            if (retryActive) onRetryAttemptStart();
          }
          break;
        case "message_update": {
          const assistantEvent = event.assistantMessageEvent;
          if (assistantEvent?.type === "text_start") {
            // 本文が始まったら thinking の末尾は用済み (phase の移行は最初の delta で知らせる)
            liveThinking.clear();
          } else if (assistantEvent?.type === "text_delta") {
            recordTokenDelta("text", assistantEvent.delta);
            if (!writingNotified) {
              writingNotified = true;
              emitStatus("writing", "応答を書いています…");
            }
            pushText(deltaMasker.push(assistantEvent.delta ?? ""));
          } else if (assistantEvent?.type === "thinking_start") {
            // ブロックごとに masker を作り直す (前のブロックの保留バッファを引き継がない)
            beginThinking();
          } else if (assistantEvent?.type === "thinking_delta") {
            recordTokenDelta("thinking", assistantEvent.delta);
            // `thinking_start` を配らないプロバイダでも、最初の delta で phase を thinking へ戻す
            if (phase.state !== "thinking") beginThinking();
            liveThinking.push(assistantEvent.delta ?? "");
          } else if (assistantEvent?.type === "toolcall_delta") {
            recordTokenDelta("toolcall", assistantEvent.delta);
          } else if (assistantEvent?.type === "thinking_end") {
            // 保留末尾は公開しない。flush() は既知の秘密値の前方一致で途絶えた断片を返し得る
            liveThinking.clear();
          }
          break;
        }
        case "message_end":
          liveThinking.clear();
          if (event.message?.role === "assistant" && event.message) {
            assistantSeen = true;
            currentAssistantId ??= nextAssistantId();
            observedAssistants.add(event.message);
            onAssistantMessage?.(event.message, currentAssistantId);
            // 最終本文だけを message_end で返すプロバイダでも、カードを閉じる前に末尾まで配る
            settleAssistantText((event.message as { content?: unknown }).content);
            const usage = parseUsage(event.message.usage);
            const endedAt = Date.now();
            // 最初の差分が toolcall で、後続差分との時間差が下限未満なら一括配信とみなし TTFT を残さない
            const isBatchedToolCall =
              firstTokenKind === "toolcall" &&
              firstTokenAt !== undefined &&
              (lastTokenAt ?? firstTokenAt) - firstTokenAt < MIN_TOOLCALL_DELTA_SPAN_MS;
            const effectiveFirstTokenAt = isBatchedToolCall ? undefined : firstTokenAt;
            // live は到着時刻を入口の形へ揃えるだけにして、計算の規則は 1 箇所に閉じ込める
            const metrics =
              assistantStartedAt === undefined
                ? undefined
                : computeMessageMetrics({
                    durationMs: endedAt - assistantStartedAt,
                    ttftMs:
                      effectiveFirstTokenAt === undefined ? undefined : effectiveFirstTokenAt - assistantStartedAt,
                    outputTokens: usage?.output,
                  });
            if (metrics) messageMetrics.set(event.message, metrics);
            if (metrics) onAssistantMetrics?.(event.message, currentAssistantId, metrics);
            if (usage || metrics) {
              emit("usage", {
                usage,
                metrics,
                context: contextUsageOf(session),
                assistantId: currentAssistantId,
              });
            }
            // usage を開いている応答へ先に配ってから閉じる。model は usage 不明のプロバイダでもここで配る
            // (role が assistant 確定なので undefined にはならず、生成元不明の null のみ返し得る)
            const model = assistantModelLabel(event.message) ?? null;
            emit("assistant_end", { assistantId: currentAssistantId, model });
            assistantStartedAt = undefined;
            resetTokenTiming();
          }
          break;
        case "tool_execution_start": {
          // ラベルがツール実行へ移るため、次の本文でもう一度「書き出し」を知らせる
          writingNotified = false;
          const id = event.toolCallId ?? "";
          // 履歴 (projectMessages) と同じ関数で判定する。結果はまだ無いので isError は載せない
          const ref = classifySkillRead(event.args, { cwd, toolName: event.toolName ?? "" });
          const skill = ref ? skillLoadOf({ id, ref, masker }) : undefined;
          // ask_user は質問を args から導出する。導出できる間はカードを出す (tool_end で回答が付く)。
          // 承認ツールは待機を登録しない呼び出しがあるため、実行前の判定でカードを止める
          const questions = hidesQuestions?.(event.toolName ?? "", event.args)
            ? undefined
            : askUserQuestionsOf(event.toolName ?? "", event.args, masker);
          // SDK は実行時刻を持たないため、イベントの到着時刻で測る (messageMetrics と同じ流儀)
          const startedAt = Date.now();
          const tool: ToolCall = {
            id,
            ...(currentAssistantId === undefined ? {} : { assistantId: currentAssistantId }),
            name: event.toolName ?? "",
            args: toolArgsSummary(event.args, masker, cwd, event.toolName),
            isError: false,
            done: false,
            output: "",
            startedAt,
            ...(skill ? { skill } : {}),
            ...(questions ? { questions } : {}),
          };
          toolStartedAt.set(id, startedAt);
          tools.set(tool.id, tool);
          emit("tool_start", {
            id: tool.id,
            name: tool.name,
            args: tool.args,
            startedAt,
            ...(currentAssistantId === undefined ? {} : { assistantId: currentAssistantId }),
            ...(skill ? { skill } : {}),
            ...(questions ? { questions } : {}),
          });
          // 待機中を「実行中」と同じ文言で出さない (複数待機では後から来た文言が勝つが、カード側で分かる)
          emitStatus(questions ? "question" : "tool", questions ? "回答を待っています…" : `${tool.name} を実行中…`);
          break;
        }
        case "tool_execution_end": {
          const output = toolResultSummary(event.result, masker);
          const id = event.toolCallId ?? "";
          const endedAt = Date.now();
          const startedAt = toolStartedAt.get(id);
          // 開始を観測できなかったカード (run の外で始まった等) には時間を付けない。片方だけ載せると
          // 表示側が「閉じた区間」として扱ってしまう
          if (startedAt !== undefined) toolTimings.set(id, { startedAt, endedAt });
          toolStartedAt.delete(id);
          const tool = tools.get(id);
          // 回答は toolResult の details から導出する。停止・中止は空配列で届き、「回答なしで終了」になる
          const details = (event.result as { details?: unknown } | null | undefined)?.details;
          const publishCard = publishCardOf(event.toolName ?? "", details, masker);
          const pullRequestCard = githubPullRequestOf(event.toolName ?? "", details, masker);
          const commentCard = githubCommentOf(event.toolName ?? "", details, masker);
          const reviewCard = githubReviewOf(event.toolName ?? "", details, masker);
          const issueCard = githubIssueOf(event.toolName ?? "", details, masker);
          const answers =
            publishCard?.answers ??
            pullRequestCard?.answers ??
            commentCard?.answers ??
            reviewCard?.answers ??
            issueCard?.answers ??
            askUserAnswersOf(event.toolName ?? "", details, masker);
          const plan = event.isError ? undefined : planOf(event.toolName ?? "", details, masker);
          if (tool) {
            tool.done = true;
            tool.isError = Boolean(event.isError);
            tool.output = output;
            if (startedAt !== undefined) tool.endedAt = endedAt;
            if (answers) tool.answers = answers;
            if (publishCard) tool.publish = publishCard.publish;
            if (pullRequestCard) tool.pullRequest = pullRequestCard.pullRequest;
            if (commentCard) tool.githubComment = commentCard.githubComment;
            if (reviewCard) tool.githubReview = reviewCard.githubReview;
            if (issueCard) tool.githubIssue = issueCard.githubIssue;
            if (plan) tool.plan = plan;
          }
          emit("tool_end", {
            id,
            name: event.toolName ?? "",
            isError: Boolean(event.isError),
            output,
            ...(startedAt === undefined ? {} : { endedAt }),
            ...(answers ? { answers } : {}),
            ...(publishCard ? { publish: publishCard.publish } : {}),
            ...(pullRequestCard ? { pullRequest: pullRequestCard.pullRequest } : {}),
            ...(commentCard ? { githubComment: commentCard.githubComment } : {}),
            ...(reviewCard ? { githubReview: reviewCard.githubReview } : {}),
            ...(issueCard ? { githubIssue: issueCard.githubIssue } : {}),
            ...(plan ? { plan } : {}),
          });
          break;
        }
        case "tool_execution_update": {
          // 途中結果を live 表示に使うのは investigate だけ。bash / grep など他のツールの update は
          // 今まで通り捨てる (イベントログをトークン単位の進捗で埋めない) ため、ツール名で絞る
          if ((event.toolName ?? "") !== INVESTIGATE_TOOL_NAME) break;
          // 送出層は最後の防衛線。ツール側とは別の masker でも効くよう、先頭部分一致の置換と
          // 末尾の不完全な秘密値の保留までここで重ねる (切り詰め後の断片は完全一致では検出できない)
          const text = masker.maskAccumulated(
            contentText((event.partialResult as { content?: unknown } | null)?.content),
          );
          if (text === "") break;
          emit("tool_progress", { id: event.toolCallId ?? "", text });
          break;
        }
        case "compaction_start":
          compactionStartedAt = Date.now();
          emitStatus("compacting", "会話を整理中…");
          break;
        case "compaction_end": {
          const durationMs = compactionStartedAt === undefined ? undefined : Date.now() - compactionStartedAt;
          compactionStartedAt = undefined;
          const compactions = recordCompactionOutcome({ session, compactionMeta, masker, cwd, event, durationMs });
          if (!compactions) break;
          emit("compaction", { compaction: compactions[compactions.length - 1], count: compactions.length });
          // 送信メッセージがまだ履歴に入っていなければ、入った時点 (message_end) まで遅らせる
          if (promptRecorded) emitResync();
          else pendingCompactionResync = true;
          break;
        }
        case "auto_retry_start": {
          retryActive = true;
          // 失敗試行の thinking を残さない (次の試行は新しいブロックとして始まる)
          liveThinking.clear();
          onRetryScheduled({
            attempt: event.attempt ?? 0,
            maxAttempts: event.maxAttempts ?? 0,
            delayMs: event.delayMs ?? 0,
            errorMessage: typeof event.errorMessage === "string" ? event.errorMessage : "",
          });
          break;
        }
        case "entry_appended":
          // auto_retry_start や entry_appended の時点では session.messages がまだ古いため、
          // microtask で 1 拍置き、投影更新後にだけ resync (失敗試行の取消) を配る
          if (event.entry?.type === "context_edit") {
            queueMicrotask(() => {
              if (finished) return;
              discardAttempt();
              liveThinking.clear();
              // 未確定の応答を捨てるのは失敗試行の取り消しだけ (通常の resync は同じ実行の継続)
              emitResync("attempt_discarded");
            });
          }
          break;
        case "auto_retry_end":
          // 系列の確定通知。待機終了の観測点には使わない (再実行の開始は次の message_start)。
          retryActive = false;
          onRetryEnd();
          break;
        case "extension_error":
          emitStatus("warning", masker.mask(typeof event.error === "string" ? event.error : String(event.error ?? "")));
          break;
        case "agent_end":
          // ターンの終わりに thinking の末尾を残さない
          liveThinking.clear();
          if (event.willRetry) emitStatus("retry", "再試行を準備中…");
          break;
        case "agent_settled": {
          const finalAssistant = lastAssistantMessage(session);
          const error =
            finalAssistant?.stopReason === "error"
              ? classifyRunError(finalAssistant.errorMessage || "モデルの実行に失敗しました")
              : undefined;
          onSettled({
            stopped: finalAssistant?.stopReason === "aborted",
            ...(error ? { error } : {}),
          });
          break;
        }
        default:
          break;
      }
    } catch (error) {
      onSettled({ error: classifyRunError(error) });
    }
  };

  return {
    listener,
    finalize,
    cancelPendingThinking: () => liveThinking.cancelPending(),
    settledAssistantText: () => (assistantSeen ? currentAssistantText : undefined),
  };
}
