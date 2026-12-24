/**
 * 会話が実行中かどうかの判定を 1 か所に置く。BFF の `SessionStore.isBusy` と同じ集合 (実行 / キュー待ち /
 * 圧縮中) で、終端と `idle` は false。画面ごとに書き分けると片側だけ追随しない経路が残る。
 */
import type { RunStatus, SessionSummary } from "../types";

export function sessionBusy(runStatus: string): boolean {
  return runStatus === "running" || runStatus === "queued" || runStatus === "compacting";
}

/** 作業フォルダを共有し得る会話の最小情報。共有するのは projectCwd を持つ過去のプロジェクト会話だけ */
type WorkdirSession = Pick<SessionSummary, "sessionId" | "projectCwd" | "status">;

/**
 * 公開元と同じ作業フォルダを共有する他会話が実行中か。受付は BFF が 409 で止めるので、ここは先回り。
 */
export function siblingRunBusy(input: {
  sessionId: string;
  projectCwd?: string;
  sessions: readonly WorkdirSession[];
}): boolean {
  const { sessionId, projectCwd, sessions } = input;
  return (
    projectCwd !== undefined &&
    sessions.some(
      (entry) => entry.sessionId !== sessionId && entry.projectCwd === projectCwd && sessionBusy(entry.status),
    )
  );
}

/** 同じ作業フォルダの会話のうち誰が実行中か。文言の出し分けに使う */
export type WorkdirBusyKind = "self" | "other";

/**
 * 同じ作業フォルダの会話が実行中か。誰が実行中かで文言を変えるため `self` / `other` を返す
 * （`serve` の `servedAppBusyKind` は集合が違うので別に持つ。あちらは圧縮中の会話を実行者として数えない）。
 */
export function workdirBusyKind(input: {
  selfStatus: RunStatus;
  sessionId: string;
  projectCwd?: string;
  sessions: readonly WorkdirSession[];
}): WorkdirBusyKind | undefined {
  if (sessionBusy(input.selfStatus)) return "self";
  return siblingRunBusy(input) ? "other" : undefined;
}
