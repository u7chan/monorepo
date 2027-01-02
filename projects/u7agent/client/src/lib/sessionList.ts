/**
 * セッション一覧の並べ替えと区切り。DOM に依存しない。
 */
import type { SessionSummary } from "../types";

/** ピン留めを先にしてから lastUsedAt の降順。同時刻は元の並び (サーバーの順) を保つ */
export function sortSessions(sessions: readonly SessionSummary[]): SessionSummary[] {
  return [...sessions].sort(
    (a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.lastUsedAt - a.lastUsedAt,
  );
}

/** 並べ替えずに入力をその順で 2 つへ分ける (サイドバーはタブで分けて描く)。順序の正は sortSessions */
export function splitByPinned(sessions: SessionSummary[]): { pinned: SessionSummary[]; rest: SessionSummary[] } {
  const pinned: SessionSummary[] = [];
  const rest: SessionSummary[] = [];
  for (const session of sessions) (session.pinned === true ? pinned : rest).push(session);
  return { pinned, rest };
}
