import type { ChatRenderItem } from "./chatItems";

/** 発言への移動の要求。`seq` は同じ発言への 2 回目を区別する */
export type ChatJumpRequest = { seq: number; sessionId: string; entryId: string; runId?: string };

export type ChatJumpStep =
  | { kind: "scroll"; index: number }
  | { kind: "load-older" }
  | { kind: "wait" }
  | { kind: "give-up" };

/**
 * 移動先の描画 index。送信直後のバブルは entry の id をまだ持たないため、実行 ID でも探す。
 * id を持つ別の発言 (同じ実行への追加発言) では代用しない。目的の発言が未読込のまま移動が終わる。
 */
function jumpIndex(items: readonly ChatRenderItem[], { entryId, runId }: ChatJumpRequest): number {
  const byEntry = items.findIndex((item) => item.kind === "message" && item.bubble.entryId === entryId);
  if (byEntry >= 0 || runId === undefined) return byEntry;
  return items.findIndex(
    (item) =>
      item.kind === "message" &&
      item.bubble.role === "user" &&
      item.bubble.entryId === undefined &&
      item.bubble.runId === runId,
  );
}

/**
 * 移動の次の一手。まだ読み込んでいない古い発言へは、見つかるまで履歴を遡る。
 * 遡っても件数が増えなければ (取得の失敗) 諦め、同じ取得を繰り返さない。
 */
export function chatJumpStep({
  request,
  items,
  historyReady,
  hasMore,
  loading,
  requestedAt,
}: {
  request: ChatJumpRequest;
  items: readonly ChatRenderItem[];
  /** 最初の履歴ページが届いたか。届く前は `hasMore` を信用できない */
  historyReady: boolean;
  hasMore: boolean;
  loading: boolean;
  /** 直前に遡りを要求したときの件数。まだ要求していなければ null */
  requestedAt: number | null;
}): ChatJumpStep {
  const index = jumpIndex(items, request);
  if (index >= 0) return { kind: "scroll", index };
  if (loading || !historyReady) return { kind: "wait" };
  if (!hasMore || requestedAt === items.length) return { kind: "give-up" };
  return { kind: "load-older" };
}
