/**
 * pi の message / tool 構造を表示用の DTO テキストへ写す純関数群。
 * 秘密値のマスクは切り詰めより先に行う (逆順だと上限の境界でキーの末尾が欠け、大部分が生のまま残る)。
 */
import { UPDATE_PLAN_TOOL_NAME } from "./plan-tool";
import { basename, dirname, resolve } from "node:path";
import { APP_DIR_REL } from "./app-paths";
import { deriveAskUserQuestions, parseAskUserAnswers } from "./ask-user-tool";
import { ASK_USER_TOOL_NAME } from "./wait-total";
import {
  REQUEST_NETWORK_ACCESS_TOOL_NAME,
  deriveNetworkAccessQuestions,
  notAskedNetworkAccess,
} from "./request-network-access-tool";
import { githubCommentOf } from "./github-comment-card";
import { githubIssueOf } from "./github-issue-card";
import { githubReviewOf } from "./github-review-card";
import { githubPullRequestOf } from "./github-pull-request-card";
import { publishCardOf } from "./publish-approval";
import { SKILL_FILE_NAME } from "./builtin-skills";
import type { PiSessionLike } from "./pi-runtime";
import { maskedSource } from "./message-source";
import { computeMessageMetrics } from "./message-metrics";
import { assistantModelLabel, historyEntriesOf, latestResetIndexOf, parseUsage } from "./pi-runtime";
import type { SecretMasker } from "./redact";
import type {
  AskUserAnswer,
  AskUserQuestion,
  AssistantAgent,
  AssistantMeta,
  ChatMessage,
  MessageMetrics,
  SkillLoad,
  ToolCall,
  ToolTiming,
} from "./schema";
import type { SessionRecord } from "./session-record";
import type { EntrySendIds } from "./session-store";

const SUMMARY_TEXT_MAX = 900;
const ARGS_TEXT_MAX = 260;

export function truncate(value: string | undefined | null, length: number): string {
  if (!value) return "";
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (part) =>
        part && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string",
    )
    .map((part) => (part as { text: string }).text)
    .join("");
}

/** 表示用の文字列から剥がす前置き。末尾のスラッシュは落として区切りを 1 つに揃える */
function cwdPrefix(cwd: string): string {
  return cwd.replace(/\/+$/, "");
}

/**
 * 構造化されたパス値用: cwd 自身は `.`、配下は `./` 付き相対、外 (`<cwd>+backup` 含む) はそのまま返す。
 */
export function cwdRelativePath(path: string, cwd: string): string {
  const base = cwdPrefix(cwd);
  if (base === "" || !path.startsWith(base)) return path;
  const rest = path.slice(base.length);
  if (rest === "") return ".";
  return rest.startsWith("/") ? `./${rest.replace(/^\/+/, "")}` : path;
}

/** 計画は毎回全件が届くため、JSON のまま出すと状態行と履歴がどの更新でも同じ見た目になる */
function planArgsSummary(items: unknown[]): string {
  const rows = items.map((item) => (item ?? {}) as { text?: unknown; status?: unknown });
  const done = rows.filter((row) => row.status === "completed").length;
  const active = rows.find((row) => row.status === "in_progress")?.text;
  return `${done}/${rows.length}${typeof active === "string" ? ` ${active}` : ""}`;
}

export function toolArgsSummary(args: unknown, masker: SecretMasker, cwd: string, toolName?: string): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  if (toolName === UPDATE_PLAN_TOOL_NAME && Array.isArray(record.items)) {
    return truncate(masker.mask(planArgsSummary(record.items)), ARGS_TEXT_MAX);
  }
  if (typeof record.command === "string") {
    return `$ ${truncate(masker.mask(record.command), ARGS_TEXT_MAX)}`;
  }
  // 畳むのは契約上パスと決まる引数のみ。本文の `<cwd>/…` (grep 検索語等) を書き換えるとコマンド挙動が変わる
  const path = record.path || record.file_path || record.filePath;
  if (typeof path === "string") return cwdRelativePath(masker.mask(path), cwd);
  try {
    return truncate(masker.mask(JSON.stringify(args)), ARGS_TEXT_MAX);
  } catch {
    return "";
  }
}

export function toolResultSummary(result: unknown, masker: SecretMasker): string {
  // SDK 側の切り詰めで先頭が欠けた場合に備え maskSafe を使う。
  return truncate(masker.maskSafe(contentText((result as { content?: unknown } | null)?.content)), SUMMARY_TEXT_MAX);
}

/**
 * 本文として数える text part があるか。表示可否は本文の有無だけで決まり、マスクは非空の本文を
 * 空へ変えないため、判定のために全文を連結・マスクしない (長い履歴の走査を軽くする)。
 */
function hasTextContent(content: unknown): boolean {
  // 空白だけの本文は画面に何も出ないため、履歴でも「本文なし」として扱う
  if (typeof content === "string") return content.trim() !== "";
  if (!Array.isArray(content)) return false;
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const textPart = part as { type?: unknown; text?: unknown };
    if (textPart.type === "text" && typeof textPart.text === "string" && textPart.text.trim() !== "") return true;
  }
  return false;
}

/**
 * session.messages の表示条件。compaction の区切り位置も同じ集合を数えるため、
 * 位置を数える側と必ず共有する (片方だけ変えると区切りがずれる)。
 */
export function isDisplayableMessage(message: { role: string; content: unknown }): boolean {
  if (message.role !== "user" && message.role !== "assistant") return false;
  return message.role === "user" || hasTextContent(message.content);
}

/**
 * 表示対象のメッセージを履歴順に返す。本文 (projectMessages) と件数 (一覧 API / 永続化 meta) で
 * 集合が食い違わないよう、判定は displayableMessageSet だけに持たせる。
 */
export function displayableMessages(session: PiSessionLike, cwd: string): PiSessionLike["messages"] {
  const displayable = displayableMessageSet(session.messages, { cwd });
  return session.messages.filter((message) => displayable.has(message));
}

/**
 * 一覧・meta の表示メッセージ数。文脈のリセットより前の履歴も数え、引き継ぎのメモやクリアが
 * 「材料が無い」と誤判定しないようにする (リセットが無ければ context の件数と同じ)。
 */
export function historyMessageCount(session: PiSessionLike, cwd: string): number {
  const inContext = displayableMessages(session, cwd).length;
  const entries = historyEntriesOf(session);
  const resetIndex = latestResetIndexOf(entries);
  if (resetIndex < 0) return inContext;
  const earlier = entries.slice(0, resetIndex).flatMap((entry) => {
    const message = entry.type === "message" ? entry.message : undefined;
    return message ? [message as PiSessionLike["messages"][number]] : [];
  });
  return inContext + displayableMessageSet(earlier, { cwd }).size;
}

/** 結果のある toolCall を 1 つ以上持つか。スキル読み込みはカードにならないため数えない */
function carriesToolCard(
  message: PiSessionLike["messages"][number],
  settled: ReadonlySet<string>,
  cwd: string,
): boolean {
  if (!Array.isArray(message.content)) return false;
  return message.content.some((part) => {
    if (!part || typeof part !== "object") return false;
    const call = part as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
    if (call.type !== "toolCall" || typeof call.id !== "string" || typeof call.name !== "string") return false;
    if (!settled.has(call.id)) return false;
    return classifySkillRead(call.arguments, { cwd, toolName: call.name }) === undefined;
  });
}

/**
 * 表示 item の集合。繰り上げ先が無いと確定済みツール (停止・中断含む) が履歴で消えるため、本文なし assistant も item にする。
 * item 列挙と件数を揃えるため判定はここ 1 箇所に置く。
 */
export function displayableMessageSet(messages: PiSessionLike["messages"], { cwd }: { cwd: string }): Set<object> {
  const settled = new Set<string>();
  for (const message of messages) {
    if (message.role === "toolResult" && typeof message.toolCallId === "string") settled.add(message.toolCallId);
  }
  const displayable = new Set<object>();
  // 同一ターンで繰り上げ先未定の結果付きツール応答。本文応答が出たら全件繰り上げ、
  // 無ければ最後の応答だけを item にして以前の応答のツールもそこへまとめる
  let owners: PiSessionLike["messages"] = [];
  const closeTurn = (): void => {
    const lastOwner = owners.at(-1);
    if (lastOwner !== undefined) displayable.add(lastOwner);
    owners = [];
  };
  for (const message of messages) {
    if (message.role === "user") {
      closeTurn();
      displayable.add(message);
      continue;
    }
    if (isDisplayableMessage(message)) {
      owners = [];
      displayable.add(message);
      continue;
    }
    if (message.role === "assistant" && carriesToolCard(message, settled, cwd)) owners.push(message);
  }
  closeTurn();
  return displayable;
}

/**
 * 優先順位を呼び出し側にも書くと経路ごとにずれるため、metrics の解決順はこの関数だけが持つ。
 * メモリ実測 → DB 実測 → SDK 記録値の順で、DB 実測にも `recorded` 用の tok/s ゲートは掛けない。
 */
function resolveMessageMetrics(
  message: PiSessionLike["messages"][number],
  messageMetrics: WeakMap<object, MessageMetrics>,
  savedMetrics?: ReadonlyMap<string, MessageMetrics>,
  assistantId?: string,
): MessageMetrics | undefined {
  const measured = messageMetrics.get(message);
  if (measured !== undefined) return measured;
  const saved = assistantId === undefined ? undefined : savedMetrics?.get(assistantId);
  if (saved !== undefined) return saved;
  const durationMs = message.durationMs;
  if (typeof durationMs !== "number" || durationMs <= 0) return undefined;
  const recorded = computeMessageMetrics({ durationMs, outputTokens: parseUsage(message.usage)?.output });
  // tok/s まで揃わない記録値は出さない: 時間だけの概算は、tok/s の欠損を実測の欠損と見分けられなくする
  if (recorded?.tokensPerSecond === undefined) return undefined;
  return { ...recorded, source: "recorded" };
}

/**
 * `payload.messages` 外の assistant 応答のメタ。未回答 ask_user 用の空バブル合成で元応答の値を `assistantId` で引く (開始・再読込時刻で代用しない)。
 * `owners` は合成しうる応答の ID (表示 item を持たないツールカードの所有者)。
 */
export function unprojectedAssistantMeta(
  messages: PiSessionLike["messages"],
  context: {
    messageMetrics: WeakMap<object, MessageMetrics>;
    assistantIds?: WeakMap<object, string>;
    /** 応答ID -> DB に保存した実測 (再起動後の引き当て) */
    savedMetrics?: ReadonlyMap<string, MessageMetrics>;
  },
  owners: ReadonlySet<string>,
): AssistantMeta[] {
  const assistantIds = context.assistantIds;
  if (assistantIds === undefined || owners.size === 0) return [];
  const projected: AssistantMeta[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const assistantId = assistantIds.get(message);
    if (assistantId === undefined || !owners.has(assistantId)) continue;
    const at = typeof message.timestamp === "number" ? message.timestamp : undefined;
    const model = assistantModelLabel(message);
    const usage = parseUsage(message.usage);
    const metrics = resolveMessageMetrics(message, context.messageMetrics, context.savedMetrics, assistantId);
    // 値の無い項目はキーごと省く (0 や現在時刻で埋めると別の応答の数値に見える)
    if (at === undefined && usage === undefined && metrics === undefined && model === undefined) continue;
    projected.push({
      assistantId,
      ...(at === undefined ? {} : { at }),
      ...(model === undefined ? {} : { model }),
      ...(usage ? { usage } : {}),
      ...(metrics ? { metrics } : {}),
    });
  }
  return projected;
}

/** 表示用メッセージへ写す文脈。履歴ページは表示範囲の外にある toolResult / 繰り上げ元も参照できるよう、
 * 全履歴ぶんの索引と表示範囲を別々に渡す (索引作りは文字列を作らない軽い走査に留める)。 */
export interface MessageProjectionContext {
  toolResults: Map<string, PiSessionLike["messages"][number]>;
  toolErrors: Map<string, boolean>;
  messageMetrics: WeakMap<object, MessageMetrics>;
  toolTimings: ReadonlyMap<string, ToolTiming>;
  /** SDK の assistant メッセージ -> 応答ID (旧データ / 未注記では引けない) */
  assistantIds?: WeakMap<object, string>;
  /** 応答ID -> DB に保存した実測 (メモリ実測の無い再起動後だけ引ける) */
  savedMetrics?: ReadonlyMap<string, MessageMetrics>;
  /** SDK の user メッセージ -> 送信ID / 実行ID */
  userSends?: WeakMap<object, EntrySendIds>;
  masker: SecretMasker;
  cwd: string;
}

/** toolResult は toolCall より後ろに来るため、id で先に結び付ける */
export function messageProjectionContext(
  messages: PiSessionLike["messages"],
  messageMetrics: WeakMap<object, MessageMetrics>,
  masker: SecretMasker,
  cwd: string,
  /** toolCallId -> BFF 計測の実行時間 (履歴の投影にだけ使う)。省略時は実行時間を載せない */
  toolTimings: ReadonlyMap<string, ToolTiming> = new Map(),
  assistantIds?: WeakMap<object, string>,
  userSends?: WeakMap<object, EntrySendIds>,
  savedMetrics?: ReadonlyMap<string, MessageMetrics>,
): MessageProjectionContext {
  const { errors, results } = toolResultsOf(messages);
  return {
    toolResults: results,
    toolErrors: errors,
    messageMetrics,
    toolTimings,
    assistantIds,
    savedMetrics,
    userSends,
    masker,
    cwd,
  };
}

/**
 * `[from, to)` を投影する。手前の繰り上げ元は見えないため呼び出し側は直前の user まで `from` を戻す。
 * 非表示メッセージの tools / skillLoads は同ターンの次の表示メッセージへ繰り上げる (繰り上げ先が無ければ `displayableMessageSet` が item 化)。
 */
export function projectMessagesRange(
  messages: PiSessionLike["messages"],
  context: MessageProjectionContext,
  range: { from?: number; to?: number } = {},
): { index: number; message: ChatMessage }[] {
  const from = Math.max(0, Math.min(messages.length, range.from ?? 0));
  const to = Math.max(from, Math.min(messages.length, range.to ?? messages.length));
  const { messageMetrics, savedMetrics, toolTimings, assistantIds, userSends, masker, cwd } = context;
  const displayable = displayableMessageSet(messages, { cwd });
  const projected: { index: number; message: ChatMessage }[] = [];
  let carried: SkillLoad[] = [];
  let carriedTools: ToolCall[] = [];
  for (let index = from; index < to; index += 1) {
    const message = messages[index];
    // ターン境界では繰り上げない (次の user メッセージを越えた先へは運ばない)
    if (message.role === "user") {
      carried = [];
      carriedTools = [];
    }
    const loads = message.role === "assistant" ? skillLoadsOf(message, context.toolErrors, cwd, masker) : [];
    const assistantId = message.role === "assistant" ? assistantIds?.get(message) : undefined;
    const tools =
      message.role === "assistant"
        ? toolCallsOf(message, context.toolResults, cwd, masker, toolTimings, assistantId)
        : [];
    if (!displayable.has(message)) {
      carried.push(...loads);
      carriedTools.push(...tools);
      continue;
    }
    // ツールだけの応答 (本文なし / 空白だけ) は本文を持たない item にする
    const text = isDisplayableMessage(message) ? masker.mask(contentText(message.content)) : "";
    const model = assistantModelLabel(message);
    const usage = message.role === "assistant" ? parseUsage(message.usage) : undefined;
    const metrics = resolveMessageMetrics(message, messageMetrics, savedMetrics, assistantId);
    const skillLoads = [...carried, ...loads];
    const projectedTools = [...carriedTools, ...tools];
    carried = [];
    carriedTools = [];
    projected.push({
      index,
      message: {
        role: message.role as "user" | "assistant",
        text,
        ...(message.role === "assistant" && assistantIds?.has(message) === true
          ? { assistantId: assistantIds.get(message) }
          : {}),
        ...(message.role === "user" && userSends?.has(message) === true
          ? {
              sendId: userSends.get(message)?.sendId,
              ...(userSends.get(message)?.runId === undefined ? {} : { runId: userSends.get(message)?.runId }),
              ...maskedSource(userSends.get(message)?.source, masker),
            }
          : {}),
        stopReason: message.role === "assistant" ? message.stopReason : undefined,
        // SDK が timestamp を持たない履歴 (旧セッション / スタブ) では at キー自体を作らない
        ...(typeof message.timestamp === "number" ? { at: message.timestamp } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(usage ? { usage } : {}),
        ...(metrics ? { metrics } : {}),
        ...(projectedTools.length > 0 ? { tools: projectedTools } : {}),
        ...(skillLoads.length > 0 ? { skillLoads } : {}),
      },
    });
  }
  return projected;
}

/** 分岐は元の応答を持ち込めるため、子のエージェントで古い応答を補わない。 */
export function legacyAssistantAgentOf({
  agent,
  meta,
}: Pick<SessionRecord, "agent" | "meta">): AssistantAgent | undefined {
  return meta.parentSessionId === undefined ? { id: agent.id, name: agent.name } : undefined;
}

export function projectMessages(
  session: PiSessionLike,
  messageMetrics: WeakMap<object, MessageMetrics>,
  masker: SecretMasker,
  cwd: string,
  toolTimings: ReadonlyMap<string, ToolTiming> = new Map(),
  assistantIds?: WeakMap<object, string>,
  userSends?: WeakMap<object, EntrySendIds>,
  savedMetrics?: ReadonlyMap<string, MessageMetrics>,
  assistantAgentOf?: (message: object) => AssistantAgent | undefined,
): ChatMessage[] {
  const context = messageProjectionContext(
    session.messages,
    messageMetrics,
    masker,
    cwd,
    toolTimings,
    assistantIds,
    userSends,
    savedMetrics,
  );
  return projectMessagesRange(session.messages, context).map(({ index, message }) => {
    const agent = message.role === "assistant" ? assistantAgentOf?.(session.messages[index]) : undefined;
    return agent === undefined ? message : { ...message, agent };
  });
}

function toolResultsOf(messages: PiSessionLike["messages"]): {
  results: Map<string, PiSessionLike["messages"][number]>;
  errors: Map<string, boolean>;
} {
  const results = new Map<string, PiSessionLike["messages"][number]>();
  const errors = new Map<string, boolean>();
  for (const message of messages) {
    if (message.role !== "toolResult" || typeof message.toolCallId !== "string") continue;
    results.set(message.toolCallId, message);
    errors.set(message.toolCallId, message.isError === true);
  }
  return { results, errors };
}

function toolCallsOf(
  message: PiSessionLike["messages"][number],
  toolResults: Map<string, PiSessionLike["messages"][number]>,
  cwd: string,
  masker: SecretMasker,
  toolTimings: ReadonlyMap<string, ToolTiming>,
  assistantId?: string,
): ToolCall[] {
  if (!Array.isArray(message.content)) return [];
  const calls: ToolCall[] = [];
  for (const part of message.content) {
    if (!part || typeof part !== "object") continue;
    const call = part as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
    if (call.type !== "toolCall" || typeof call.id !== "string" || typeof call.name !== "string") continue;
    if (classifySkillRead(call.arguments, { cwd, toolName: call.name })) continue;
    const result = toolResults.get(call.id);
    if (!result) continue;
    // ask_user の質問 / 回答は詳細 DTO。skill と違い、ライブと履歴の両方で同じ ToolCall が持つ。
    // 承認ツールはカードを出さずに断った呼び出しがあり、引数からは区別できないので結果の印を正にする
    const questions =
      call.name === REQUEST_NETWORK_ACCESS_TOOL_NAME && notAskedNetworkAccess(result.details)
        ? undefined
        : askUserQuestionsOf(call.name, call.arguments, masker);
    const answers = askUserAnswersOf(call.name, result.details, masker);
    const publishCard = publishCardOf(call.name, result.details, masker);
    const timing = toolTimings.get(call.id);
    calls.push({
      id: call.id,
      ...(assistantId === undefined ? {} : { assistantId }),
      name: call.name,
      args: toolArgsSummary(call.arguments, masker, cwd, call.name),
      isError: result.isError === true,
      done: true,
      output: toolResultSummary(result, masker),
      ...(timing ? { startedAt: timing.startedAt, endedAt: timing.endedAt } : {}),
      ...(questions ? { questions } : {}),
      ...(answers ? { answers } : {}),
      ...publishCard,
      ...githubPullRequestOf(call.name, result.details, masker),
      ...githubCommentOf(call.name, result.details, masker),
      ...githubReviewOf(call.name, result.details, masker),
      ...githubIssueOf(call.name, result.details, masker),
    });
  }
  return calls;
}

/**
 * 承認の args は `host` / `reason` を先にマスクしてから導出する。正規化は scheme と path を落とすため、
 * 導出後の完全一致マスクでは登録済みの秘密 URL に一致せず、資格情報が `host` に残る。
 */
function maskNetworkAccessArgs(args: unknown, masker: SecretMasker): unknown {
  if (!args || typeof args !== "object") return args;
  const { host, reason } = args as { host?: unknown; reason?: unknown };
  return {
    ...args,
    ...(typeof host === "string" ? { host: masker.mask(host) } : {}),
    ...(typeof reason === "string" ? { reason: masker.mask(reason) } : {}),
  };
}

/**
 * 質問 / 回答は args と toolResult の `details` 由来で、content に掛かる secret マスク (`secret-guard.ts`
 * のインライン拡張) を通らない。DTO に載せる前にここで必ずマスクする。
 */
export function askUserQuestionsOf(
  toolName: string,
  args: unknown,
  masker: SecretMasker,
): AskUserQuestion[] | undefined {
  // 承認ツールも同じカードで描く (質問は BFF が固定し、モデルの `reason` だけを説明文として使う)
  const questions =
    toolName === ASK_USER_TOOL_NAME
      ? deriveAskUserQuestions(args)
      : toolName === REQUEST_NETWORK_ACCESS_TOOL_NAME
        ? deriveNetworkAccessQuestions(maskNetworkAccessArgs(args, masker))
        : undefined;
  if (!questions) return undefined;
  return questions.map((question) => ({
    ...question,
    question: masker.mask(question.question),
    ...(question.header !== undefined ? { header: masker.mask(question.header) } : {}),
    ...(question.host !== undefined ? { host: masker.mask(question.host) } : {}),
    ...(question.placeholder !== undefined ? { placeholder: masker.mask(question.placeholder) } : {}),
    ...(question.options
      ? {
          options: question.options.map((option) => ({
            label: masker.mask(option.label),
            ...(option.description !== undefined && option.description !== ""
              ? { description: masker.mask(option.description) }
              : {}),
          })),
        }
      : {}),
  }));
}

/** 回答の復元 (通常は toolResult の `details`)。停止・中止では空配列 = 「回答なしで終了」 */
export function askUserAnswersOf(
  toolName: string,
  details: unknown,
  masker: SecretMasker,
): AskUserAnswer[] | undefined {
  if (toolName !== ASK_USER_TOOL_NAME && toolName !== REQUEST_NETWORK_ACCESS_TOOL_NAME) return undefined;
  const answers = parseAskUserAnswers(details);
  if (!answers) return undefined;
  return answers.map((answer) => ({
    ...answer,
    ...(answer.selected ? { selected: answer.selected.map((label) => masker.mask(label)) } : {}),
    ...(answer.text !== undefined ? { text: masker.mask(answer.text) } : {}),
  }));
}

interface SkillReadRef {
  /** 解決後の絶対パス (マスク前) */
  path: string;
  /** 親ディレクトリ名 (マスク前) */
  name: string;
  offset?: number;
  limit?: number;
}

/**
 * 撤去済みカタログスキルの仮想パス (`.u7agent/agent-skills/<segment>/SKILL.md`) を**履歴表示のためだけ**に表示名へ戻す (実行互換ではない)。
 * 対象外・壊れた percent encoding は undefined (呼び出し側はディレクトリ名を使用)。
 */
function legacyCatalogSkillName(path: string): string | undefined {
  const [appDir, skillsDir, segment, fileName] = path.split(/[\\/]/).slice(-4);
  if (appDir !== APP_DIR_REL || skillsDir !== "agent-skills" || fileName !== SKILL_FILE_NAME || !segment) {
    return undefined;
  }
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/**
 * `read` の引数がスキル読込かを判定 (絶対 / 相対 / `.` / `..` のみ、`~`・`@`・`file://`・Unicode 空白正規化は非対応)。
 * ライブと履歴の食い違い防止でツール名もここで検査し、秘密値の `/` で壊れないようマスクは呼び出し側後段で行う。
 */
export function classifySkillRead(
  args: unknown,
  { cwd, toolName }: { cwd: string; toolName: string },
): SkillReadRef | undefined {
  // write / edit / grep などが path に SKILL.md を持ってもスキル読み込みではない
  if (toolName !== "read") return undefined;
  if (!args || typeof args !== "object") return undefined;
  const record = args as Record<string, unknown>;
  const rawPath = record.file_path ?? record.path;
  if (typeof rawPath !== "string" || rawPath === "") return undefined;
  // ~ 展開・@ 接頭辞・file:// は pi の resolveToCwd 全互換を狙わないため分類しない
  if (rawPath.startsWith("~") || rawPath.startsWith("@") || rawPath.startsWith("file:")) return undefined;
  const path = resolve(cwd, rawPath);
  const fileName = basename(path);
  if (fileName !== SKILL_FILE_NAME) return undefined;
  const ref: SkillReadRef = {
    path,
    // ルート直下の SKILL.md は親ディレクトリ名が空になるため、pi と同じくファイル名へ落とす。
    // 旧カタログの仮想パスはセグメントが percent encoding 済みなので、表示用の名前に戻す
    name: legacyCatalogSkillName(path) ?? (basename(dirname(path)) || fileName),
  };
  if (typeof record.offset === "number") ref.offset = record.offset;
  if (typeof record.limit === "number") ref.limit = record.limit;
  return ref;
}

/** 分類済みの read を DTO へ。name / path のマスクは解決 → 分類の後に行う */
export function skillLoadOf({
  id,
  ref,
  masker,
  isError,
}: {
  id: string;
  ref: SkillReadRef;
  masker: SecretMasker;
  isError?: boolean;
}): SkillLoad {
  return {
    id,
    name: masker.mask(ref.name),
    path: masker.mask(ref.path),
    ...(ref.offset !== undefined ? { offset: ref.offset } : {}),
    ...(ref.limit !== undefined ? { limit: ref.limit } : {}),
    ...(isError ? { isError: true } : {}),
  };
}

/** assistant メッセージの toolCall part を part 順に見て、スキル読み込みだけを DTO にする */
function skillLoadsOf(
  message: PiSessionLike["messages"][number],
  toolErrors: Map<string, boolean>,
  cwd: string,
  masker: SecretMasker,
): SkillLoad[] {
  if (!Array.isArray(message.content)) return [];
  const loads: SkillLoad[] = [];
  for (const part of message.content) {
    if (!part || typeof part !== "object") continue;
    const call = part as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
    if (call.type !== "toolCall" || typeof call.id !== "string" || typeof call.name !== "string") continue;
    const ref = classifySkillRead(call.arguments, { cwd, toolName: call.name });
    if (!ref) continue;
    const hasResult = toolErrors.has(call.id);
    // 結果が無い read は、abort で一度も実行されていないときだけ発火扱いにしない。それ以外の欠落
    // (crash / restart・compaction 境界) は実行済みなのでロードとして出す。
    if (!hasResult && message.stopReason === "aborted") continue;
    loads.push(skillLoadOf({ id: call.id, ref, masker, isError: hasResult && toolErrors.get(call.id) === true }));
  }
  return loads;
}
