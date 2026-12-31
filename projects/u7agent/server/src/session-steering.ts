/**
 * 追加入力の配送状態の導出。SDK は `steeringMode: "all"` のとき実キューをまとめてドレインするため、
 * 「SDK が取り出してもう取り消せない (taken)」は保存せず、実キューの残数との差から導出する。
 */
import type { SessionRecord } from "./session-record";

/** SDK が実キューを一括でドレインする設定か (スタブは `steeringMode` を持たないことがある) */
export function batchesSteering(record: SessionRecord): boolean {
  return record.session.steeringMode === "all";
}

/**
 * SDK 実キューに未注入で残る件数 (`"all"` では末尾側)。
 * 公開 API 不在時は 0 に倒し、取り消せない送信を取り消せるように見せない。
 */
export function sdkQueueLength(record: SessionRecord): number {
  try {
    return record.session.agent?.peekQueuedMessages?.().length ?? 0;
  } catch {
    return 0;
  }
}

/**
 * SDK ドレイン済みで取消不能な送信 ID (`handedOff && steered` から実キュー件数を引いた先頭分)。
 * 一括ドレイン非対応の SDK では前提が成り立たないため空を返し、実キュー件数判定へ委ねる。
 */
export function takenSendIdsOf(record: SessionRecord): Set<string> {
  if (!batchesSteering(record)) return new Set();
  const steered = record.queue.filter((item) => item.handedOff === true && item.steered === true);
  const taken = Math.max(0, steered.length - sdkQueueLength(record));
  return new Set(steered.slice(0, taken).map((item) => item.sendId));
}
