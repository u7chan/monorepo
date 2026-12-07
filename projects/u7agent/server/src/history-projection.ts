/**
 * GUI 用の全履歴投影。保存の正は session.jsonl の entry 列のままで、SDK の実行コンテキスト
 * (session.messages) と表示用の履歴を分ける。位置と状態は entry の並びと session.messages の
 * 照合だけで導出し、「最新の compaction より古い = summarized」のような配列 index 依存の判定はしない。
 *
 * ページの切り出しは entry の並びで行い、文字列化 (マスク・切り詰め) は選んだ範囲だけに掛ける。
 * ツール結果の索引と繰り上げ元の走査だけは全履歴を参照する (どちらも文字列を作らない軽い走査)。
 */
import { compactionsFromEntries } from "./compaction-view";
import type { PiSessionEntryLike, PiSessionLike } from "./pi-runtime";
import { historyEntriesOf, isContextResetEntry, latestResetIdOf, latestResetIndexOf } from "./pi-runtime";
import type { SecretMasker } from "./redact";
import type { AssistantAgent, ChatMessage, HistoryContextState, HistoryItem, HistoryPage, TurnEnd } from "./schema";
import type { SessionRecord } from "./session-record";
import { ASSISTANT_AGENT_FIELD, ASSISTANT_ID_FIELD, storedAssistantAgent } from "./session-store";
import {
  displayableMessageSet,
  isDisplayableMessage,
  legacyAssistantAgentOf,
  messageProjectionContext,
  projectMessagesRange,
} from "./session-projection";

export const HISTORY_PAGE_LIMIT_DEFAULT = 50;
export const HISTORY_PAGE_LIMIT_MAX = 200;

export type HistoryPageResult = { ok: true; page: HistoryPage } | { ok: false; reason: "unknown-cursor" };

type HistoryMessage = PiSessionLike["messages"][number];

interface MessageItemDescriptor {
  kind: "message";
  id: string;
  entryIndex: number;
  message: HistoryMessage;
  context: HistoryContextState;
  /** 本文ありの応答か。item 化の可否とは別で、ターン結末を付ける先の判定に使う */
  hasText: boolean;
  assistantId?: string;
  legacyAgent?: AssistantAgent;
}

interface CompactionItemDescriptor {
  kind: "compaction";
  id: string;
  entryIndex: number;
}

interface ContextResetItemDescriptor {
  kind: "context-reset";
  id: string;
  entryIndex: number;
  at?: number;
}

type ItemDescriptor = MessageItemDescriptor | CompactionItemDescriptor | ContextResetItemDescriptor;

/** SDK が id を持たない旧履歴 (スタブ等) でもページを跨いで同一視できる安定 id */
function entryIdAt(entry: PiSessionEntryLike, index: number): string {
  return typeof entry.id === "string" && entry.id !== "" ? entry.id : `legacy-${index}`;
}

function messageOf(entry: PiSessionEntryLike): HistoryMessage | undefined {
  return entry.type === "message" && entry.message ? (entry.message as HistoryMessage) : undefined;
}

/** 表示対象 (user / 本文のある assistant / ツールの行き先を失う応答) と compaction だけを時系列に並べる */
function describeEntries(
  entries: PiSessionEntryLike[],
  session: PiSessionLike,
  cwd: string,
  legacyAgent: AssistantAgent | undefined,
): ItemDescriptor[] {
  const inContext = new Set<object>(session.messages);
  const displayable = displayableMessageSet(
    entries.flatMap((entry) => {
      const message = messageOf(entry);
      return message === undefined ? [] : [message];
    }),
    { cwd },
  );
  const resetIndex = latestResetIndexOf(entries);
  // リセットより前の圧縮は、いま効いている要約ではない (件数の境界にも使わない)
  let latestCompactionIndex = -1;
  entries.forEach((entry, index) => {
    if (entry.type === "compaction" && index > resetIndex) latestCompactionIndex = index;
  });
  // 最新の compaction が保持した範囲の先頭。firstKeptEntryId は metadata entry を指し得るため、
  // メッセージ entry とみなさず「その entry 以降が有効」として位置だけを使う。
  let keepStartIndex = -1;
  if (latestCompactionIndex >= 0) {
    const firstKept = String(entries[latestCompactionIndex].firstKeptEntryId ?? "");
    if (firstKept !== "") {
      keepStartIndex = entries.findIndex((entry, index) => entryIdAt(entry, index) === firstKept);
    }
    if (keepStartIndex < 0) keepStartIndex = latestCompactionIndex;
  }
  const descriptors: ItemDescriptor[] = [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (isContextResetEntry(entry)) {
      // さらに前の文脈へ同じ名前を持ち越さないため、旧形式の境界でも差し替える。
      legacyAgent = storedAssistantAgent((entry.data as { previousAgent?: unknown } | undefined)?.previousAgent);
      const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
      descriptors.push({
        kind: "context-reset",
        id: entryIdAt(entry, index),
        entryIndex: index,
        ...(Number.isFinite(at) ? { at } : {}),
      });
      continue;
    }
    if (entry.type === "compaction") {
      descriptors.push({ kind: "compaction", id: entryIdAt(entry, index), entryIndex: index });
      continue;
    }
    const message = messageOf(entry);
    if (!message || !displayable.has(message)) continue;
    const context: HistoryContextState =
      index < resetIndex
        ? "reset"
        : inContext.has(message)
          ? "active"
          : latestCompactionIndex >= 0 && index < keepStartIndex
            ? "summarized"
            : "excluded";
    const savedAssistantId = (entry as Record<string, unknown>)[ASSISTANT_ID_FIELD];
    const assistantId = typeof savedAssistantId === "string" && savedAssistantId !== "" ? savedAssistantId : undefined;
    descriptors.push({
      kind: "message",
      id: entryIdAt(entry, index),
      entryIndex: index,
      message,
      context,
      hasText: isDisplayableMessage(message),
      ...(assistantId === undefined ? {} : { assistantId }),
      ...(message.role !== "assistant" || context === "excluded" || legacyAgent === undefined ? {} : { legacyAgent }),
    });
  }
  return descriptors.reverse();
}

/** 表示しないメッセージ (ツール結果など) を挟みつつ、entry の index と messages の index を対応させる */
function buildMessageIndex(entries: PiSessionEntryLike[]): {
  messages: HistoryMessage[];
  entryIndexByMessage: number[];
} {
  const messages: HistoryMessage[] = [];
  const entryIndexByMessage: number[] = [];
  entries.forEach((entry, index) => {
    const message = messageOf(entry);
    if (!message) return;
    messages.push(message);
    entryIndexByMessage.push(index);
  });
  return { messages, entryIndexByMessage };
}

/** entryIndexByMessage が昇順であることを使って、entry index 以上/より大きい最初の messages index を返す */
function lowerBound(entryIndexByMessage: number[], entryIndex: number): number {
  let low = 0;
  let high = entryIndexByMessage.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (entryIndexByMessage[mid] < entryIndex) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** 送信IDと実行IDは、リロードや別タブの resync でもエコーと entry を対応付けるために写す。
 * 実行時の対応表は再起動で消えるため、保存済み entry はストアの対応 (entrySends) から復元する */
function sendIdsOf(
  descriptor: MessageItemDescriptor,
  record: SessionRecord,
): { sendId: string; runId?: string } | undefined {
  if (descriptor.message.role !== "user") return undefined;
  return record.userMessageSends.get(descriptor.message) ?? record.entrySends.get(descriptor.id);
}

/**
 * ターンの結末を、そのターンの最後の本文あり応答 item の id から引ける表にする。付与先をブランチ
 * 全体の descriptor 列で先に決める: 選択範囲だけで決めると、古いページの末尾で切れたターンの item に
 * も載ってしまう。run の結末を持たないターン (未終端 / 再起動後) と user entry を持たないターンは載せない。
 */
function turnEndsByLastAnswer(descriptors: ItemDescriptor[], record: SessionRecord): Map<string, TurnEnd> {
  const ends = new Map<string, TurnEnd>();
  let runId: string | undefined;
  let lastAnswerId: string | undefined;
  const closeTurn = (): void => {
    const end = runId === undefined ? undefined : record.runOutcomes.get(runId);
    if (end !== undefined && lastAnswerId !== undefined) ends.set(lastAnswerId, end);
    lastAnswerId = undefined;
  };
  for (const descriptor of descriptors) {
    if (descriptor.kind !== "message") continue;
    if (descriptor.message.role === "user") {
      const nextRunId = sendIdsOf(descriptor, record)?.runId;
      // 同じ実行へ注入された追加入力は新しいターンを開かない (Done は実行の最後の応答だけに付ける)
      if (runId !== undefined && nextRunId === runId) continue;
      closeTurn();
      runId = nextRunId;
      continue;
    }
    // 本文の無い応答 (繰り上げ先を失ったツールの item) に結末を移すと、表示側が本文の有無で
    // 落とすため Done / Stopped が消える。本文のある最後の応答を付け先にする
    if (!descriptor.hasText) continue;
    lastAnswerId = descriptor.id;
  }
  closeTurn();
  return ends;
}

function projectItems({
  record,
  entries,
  selected,
  startEntryIndex,
  endEntryIndex,
  masker,
  cwd,
  turnEnds,
}: {
  record: SessionRecord;
  entries: PiSessionEntryLike[];
  selected: ItemDescriptor[];
  startEntryIndex: number;
  endEntryIndex: number;
  masker: SecretMasker;
  cwd: string;
  turnEnds: Map<string, TurnEnd>;
}): HistoryItem[] {
  const { session } = record;
  const { messages, entryIndexByMessage } = buildMessageIndex(entries);
  const context = messageProjectionContext(
    messages,
    record.messageMetrics,
    masker,
    cwd,
    record.toolTimings,
    record.assistantMessageIds,
    record.userMessageSends,
    record.savedMetrics,
  );
  // 繰り上げ (本文の無い assistant の tools / skillLoads) はターンを跨がないため、直近の user
  // から投影すればページ先頭の項目も同じ結果になる (projected 側ではページ先頭以降だけを拾う)。
  let projectionStartIndex = 0;
  for (let index = startEntryIndex - 1; index >= 0; index -= 1) {
    if (messageOf(entries[index])?.role === "user") {
      projectionStartIndex = index;
      break;
    }
  }
  const startMessage = lowerBound(entryIndexByMessage, projectionStartIndex);
  const endMessage = lowerBound(entryIndexByMessage, endEntryIndex);
  const projected = projectMessagesRange(messages, context, { from: startMessage, to: endMessage });
  const projectedById = new Map<string, ChatMessage>();
  for (const item of projected) {
    if (entryIndexByMessage[item.index] < startEntryIndex) continue;
    const entryIndex = entryIndexByMessage[item.index];
    projectedById.set(entryIdAt(entries[entryIndex], entryIndex), item.message);
  }
  const compactionsById = new Map(
    compactionsFromEntries(entries, session.messages, record.compactionMeta, masker, cwd).map((compaction) => [
      compaction.id,
      compaction,
    ]),
  );
  return selected.map((descriptor): HistoryItem => {
    if (descriptor.kind === "context-reset") {
      return {
        kind: "context-reset",
        id: descriptor.id,
        ...(descriptor.at !== undefined ? { at: descriptor.at } : {}),
      };
    }
    if (descriptor.kind === "compaction") {
      return {
        kind: "compaction",
        id: descriptor.id,
        // compactionsFromEntries は同じ entry 列から組むため必ず引ける (欠落時は空の要約へ縮退)
        compaction: compactionsById.get(descriptor.id) ?? {
          id: descriptor.id,
          parentId: null,
          timestamp: "",
          summary: "",
          firstKeptEntryId: "",
          tokensBefore: 0,
        },
      };
    }
    const item = projectedById.get(descriptor.id);
    const send = sendIdsOf(descriptor, record);
    const assistantId =
      descriptor.message.role === "assistant"
        ? (record.assistantMessageIds.get(descriptor.message) ?? descriptor.assistantId)
        : undefined;
    const agent =
      descriptor.message.role === "assistant"
        ? (record.assistantMessageAgents.get(descriptor.message) ??
          storedAssistantAgent((entries[descriptor.entryIndex] as Record<string, unknown>)[ASSISTANT_AGENT_FIELD]) ??
          descriptor.legacyAgent)
        : undefined;
    // ランの所要時間と結末は開始送信だけが持つ (steering の送信へ複製しない)。値は finish() が控えた
    // ものを run id で引き、再起動 / sweep で消えた分は載せない
    const outcome =
      send?.runId !== undefined && record.runInitialSends.get(send.runId) === send.sendId
        ? record.runOutcomes.get(send.runId)
        : undefined;
    const turnEnd = turnEnds.get(descriptor.id);
    return {
      kind: "message",
      id: descriptor.id,
      context: descriptor.context,
      ...(send !== undefined ? { sendId: send.sendId } : {}),
      ...(assistantId !== undefined ? { assistantId } : {}),
      ...(agent !== undefined ? { agent } : {}),
      ...(send?.runId !== undefined ? { runId: send.runId } : {}),
      ...(outcome !== undefined ? { runDurationMs: outcome.durationMs, runOutcome: outcome.outcome } : {}),
      ...(turnEnd !== undefined ? { turnEnd } : {}),
      role: item?.role ?? (descriptor.message.role as "user" | "assistant"),
      text: item?.text ?? "",
      ...(item?.stopReason !== undefined ? { stopReason: item.stopReason } : {}),
      ...(item?.at !== undefined ? { at: item.at } : {}),
      ...(item?.model !== undefined ? { model: item.model } : {}),
      ...(item?.usage ? { usage: item.usage } : {}),
      ...(item?.metrics ? { metrics: item.metrics } : {}),
      ...(item?.tools ? { tools: item.tools } : {}),
      ...(item?.skillLoads ? { skillLoads: item.skillLoads } : {}),
    };
  });
}

/**
 * 現行ブランチの履歴ページを組む。`before` はその item より古い範囲を返す排他的カーソルで、
 * 存在しない id は unknown-cursor として呼び出し側で 400 にする。
 */
export function projectHistoryPage({
  record,
  masker,
  cwd,
  before,
  limit = HISTORY_PAGE_LIMIT_DEFAULT,
}: {
  record: SessionRecord;
  masker: SecretMasker;
  cwd: string;
  before?: string;
  limit?: number;
}): HistoryPageResult {
  const { session } = record;
  const entries = historyEntriesOf(session);
  const descriptors = describeEntries(entries, session, cwd, legacyAssistantAgentOf(record));
  const turnEnds = turnEndsByLastAnswer(descriptors, record);
  // 件数は最新のリセット以降だけ数える。リセットより前は位置でクライアントが文脈外にする
  const messages = descriptors.filter(
    (descriptor): descriptor is MessageItemDescriptor =>
      descriptor.kind === "message" && descriptor.context !== "reset",
  );
  const summarizedMessageCount = messages.filter((descriptor) => descriptor.context === "summarized").length;
  const active = messages.find((descriptor) => descriptor.context === "active");
  // 要約で置き換わった範囲が無いときは境界を出さない (全件 active にラベルを付けない)
  const activeContextStartId = summarizedMessageCount > 0 ? (active?.id ?? null) : null;
  const latestResetId = latestResetIdOf(session);

  let endEntryIndex = entries.length;
  if (before !== undefined) {
    const found = entries.findIndex((entry, index) => entryIdAt(entry, index) === before);
    if (found === -1) return { ok: false, reason: "unknown-cursor" };
    endEntryIndex = found;
  }
  // 古い側へ limit 件 + もう 1 件まで見て hasMore を決める。投影は選んだ範囲にだけ掛ける
  const pageable = descriptors.filter((descriptor) => descriptor.entryIndex < endEntryIndex);
  const window = pageable.slice(Math.max(0, pageable.length - limit - 1));
  const hasMore = window.length > limit;
  const selected = hasMore ? window.slice(window.length - limit) : window;
  const startEntryIndex = selected.length > 0 ? selected[0].entryIndex : endEntryIndex;
  // ページの先頭 item の直前にある item。クライアントはこれで「保持分と繋がるか」を判定し、
  // 繋がらない (別タブで limit 以上追記された / 分岐が変わった) ときは欠落区間を取り直す
  const startIndexInPageable = pageable.length - selected.length;
  const prevCursor = selected.length > 0 && startIndexInPageable > 0 ? pageable[startIndexInPageable - 1].id : null;
  return {
    ok: true,
    page: {
      sessionId: record.id,
      items:
        selected.length > 0
          ? projectItems({ record, entries, selected, startEntryIndex, endEntryIndex, masker, cwd, turnEnds })
          : [],
      nextCursor: hasMore ? selected[0].id : null,
      prevCursor,
      hasMore,
      activeContextStartId,
      messageCount: messages.length,
      summarizedMessageCount,
      ...(latestResetId !== undefined ? { contextResetId: latestResetId } : {}),
    },
  };
}
