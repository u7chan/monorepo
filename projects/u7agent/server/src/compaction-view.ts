/**
 * compaction entry を表示用の CompactionInfo へ写す。位置を復元できるのは最新の 1 件だけで、
 * entry に残らない値 (reason / estimatedTokensAfter) は受信時に compactionMeta へ控える。
 */
import type { PiCompactionResult, PiSessionEntryLike, PiSessionEvent, PiSessionLike } from "./pi-runtime";
import { branchEntriesOf, historyEntriesOf, parseUsage } from "./pi-runtime";
import type { SecretMasker } from "./redact";
import type { CompactionInfo } from "./schema";
import { CompactionReasonSchema } from "./schema";
import type { CompactionMeta, SessionRecord } from "./session-record";
import { displayableMessageSet } from "./session-projection";

/** compaction entry のうち最後の 1 件の index (context に残るのはこの 1 件だけ) */
function latestCompactionIndex(entries: PiSessionEntryLike[]): number {
  let latest = -1;
  for (let index = 0; index < entries.length; index += 1) {
    if (entries[index].type === "compaction") latest = index;
  }
  return latest;
}

/**
 * 最新 compaction で context に残った古い側の表示メッセージ数 (区切り index)。
 * overflow 回復で落ちた分がずれるため、位置は messages 側で数え entry は手前判定のみに使う。
 */
function keptMessageCount(
  messages: PiSessionLike["messages"],
  entries: PiSessionEntryLike[],
  compactionIndex: number,
  cwd: string,
): number {
  const displayable = displayableMessageSet(messages, { cwd });
  const entryIndexByMessage = new Map<object, number>();
  entries.forEach((entry, index) => {
    if (entry.type === "message" && entry.message) entryIndexByMessage.set(entry.message, index);
  });
  let count = 0;
  for (const message of messages) {
    const index = entryIndexByMessage.get(message);
    // context 先頭の compactionSummary など、entry に対応しないメッセージは数えない
    if (index === undefined || index >= compactionIndex) continue;
    if (!displayable.has(message)) continue;
    count += 1;
  }
  return count;
}

/** session.messages ではなく entry を正として圧縮履歴を組む。要約も他の出力と同じくマスクする。 */
export function compactionsFromEntries(
  entries: PiSessionEntryLike[],
  messages: PiSessionLike["messages"],
  compactionMeta: Map<string, CompactionMeta>,
  masker: SecretMasker,
  cwd: string,
): CompactionInfo[] {
  const compactionIndexes = entries
    .map((entry, index) => (entry.type === "compaction" ? index : -1))
    .filter((index) => index >= 0);
  if (compactionIndexes.length === 0) return [];
  const latestIndex = compactionIndexes[compactionIndexes.length - 1];
  return compactionIndexes.map((entryIndex) => {
    const entry = entries[entryIndex];
    const meta = compactionMeta.get(String(entry.id));
    const usage = parseUsage(entry.usage);
    return {
      id: String(entry.id),
      parentId: typeof entry.parentId === "string" ? entry.parentId : null,
      timestamp: typeof entry.timestamp === "string" ? entry.timestamp : "",
      summary: masker.mask(typeof entry.summary === "string" ? entry.summary : ""),
      firstKeptEntryId: String(entry.firstKeptEntryId ?? ""),
      tokensBefore: typeof entry.tokensBefore === "number" ? entry.tokensBefore : 0,
      ...(usage ? { usage } : {}),
      ...(entry.fromHook === true ? { fromHook: true } : {}),
      ...(entryIndex === latestIndex
        ? { beforeMessageIndex: keptMessageCount(messages, entries, entryIndex, cwd) }
        : {}),
      ...(meta?.reason ? { reason: meta.reason } : {}),
      ...(meta?.estimatedTokensAfter !== undefined ? { estimatedTokensAfter: meta.estimatedTokensAfter } : {}),
      ...(meta?.durationMs !== undefined ? { durationMs: meta.durationMs } : {}),
    };
  });
}

/** session を入力にする版 (compactionsFromEntries の薄いラッパー) */
function projectCompactions(
  session: PiSessionLike,
  compactionMeta: Map<string, CompactionMeta>,
  masker: SecretMasker,
  cwd: string,
): CompactionInfo[] {
  return compactionsFromEntries(historyEntriesOf(session), session.messages, compactionMeta, masker, cwd);
}

/** record を入力にする版 */
export function compactionsOf(record: SessionRecord, masker: SecretMasker, cwd: string): CompactionInfo[] {
  return projectCompactions(record.session, record.compactionMeta, masker, cwd);
}

/**
 * compaction_end の結果を最新 entry へ紐づけ更新履歴を返す (SDK は entry・messages 更新後に発火)。
 * result なし・aborted・errorMessage ありは記録せず undefined を返す。
 */
export function recordCompactionOutcome({
  session,
  compactionMeta,
  masker,
  cwd,
  event,
  durationMs,
}: {
  session: PiSessionLike;
  compactionMeta: Map<string, CompactionMeta>;
  masker: SecretMasker;
  cwd: string;
  event: PiSessionEvent;
  /** BFF 計測の圧縮時間 (compaction_start から compaction_end の到着まで) */
  durationMs?: number;
}): CompactionInfo[] | undefined {
  if (event.aborted || event.errorMessage || !event.result) return undefined;
  const entries = branchEntriesOf(session);
  const latestIndex = latestCompactionIndex(entries);
  if (latestIndex < 0) return undefined;
  const result = event.result as PiCompactionResult;
  const reason = CompactionReasonSchema.safeParse(event.reason);
  const estimated = result.estimatedTokensAfter;
  compactionMeta.set(String(entries[latestIndex].id), {
    ...(reason.success ? { reason: reason.data } : {}),
    ...(typeof estimated === "number" ? { estimatedTokensAfter: estimated } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  });
  const compactions = projectCompactions(session, compactionMeta, masker, cwd);
  return compactions.length > 0 ? compactions : undefined;
}
