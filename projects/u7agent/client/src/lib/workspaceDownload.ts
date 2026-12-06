/**
 * チャット本文とプレビューが共有するファイル 1 件のダウンロード。API と DOM は注入で受け、
 * 保存を始める前の判定 (単体ファイルか・まだ有効か) だけをここに持つ。
 */
import type { FileDownloadCheck } from "../types";
import { apiFailureStatus } from "./errors";

/** busy は同じパスの実行中で、呼び出し側は何も出さない */
export type DownloadOutcome =
  | { kind: "started" }
  | { kind: "failed"; message: string }
  | { kind: "discarded" }
  | { kind: "busy" };

export type WorkspaceDownloaderDeps = {
  check: (fetchPath: string) => Promise<FileDownloadCheck>;
  start: (fetchPath: string, name: string) => void;
};

/** プレビューのダウンロードを、会話の切替で失効させるための手掛かり */
export type DownloadScope = {
  /** 確定済みの会話の ID。切替の取得が終わるまで変わらない */
  readonly sessionId: string;
  /** 会話の切替の開始で進む世代を読む。取得が終わるまでの間に届いた結果も止める */
  readonly switchSeq: () => number;
};

export const DOWNLOAD_TARGET_CHANGED = "ファイルがフォルダに変わっています";

/** status ごとに文言を決める。サーバーの文言は英語で、本文の脇に出すには長い */
export function downloadFailureMessage(error: unknown): string {
  switch (apiFailureStatus(error)) {
    case 404:
      return "ファイルが見つかりません";
    case 413:
      return "サイズが上限を超えているためダウンロードできません";
    case 400:
      return "このファイルはダウンロードできません";
    default:
      return "ダウンロードを開始できませんでした。もう一度お試しください";
  }
}

export function createWorkspaceDownloader(deps: WorkspaceDownloaderDeps) {
  const running = new Set<string>();
  return {
    /**
     * isCurrent は check の成否どちらの直後にも確かめ、切替・対象変更・unmount 後の結果は捨てる。
     * `<a download>` は始めた後の差し替えや転送の失敗を捕捉できない。
     */
    async download(fetchPath: string, isCurrent: () => boolean): Promise<DownloadOutcome> {
      if (running.has(fetchPath)) return { kind: "busy" };
      running.add(fetchPath);
      try {
        const check = await deps.check(fetchPath);
        if (!isCurrent()) return { kind: "discarded" };
        // フォルダへ差し替わっていると check は archive で成功し、確認なしで ZIP が始まってしまう
        if (check.kind !== "file") return { kind: "failed", message: DOWNLOAD_TARGET_CHANGED };
        deps.start(fetchPath, check.name);
        return { kind: "started" };
      } catch (error) {
        if (!isCurrent()) return { kind: "discarded" };
        return { kind: "failed", message: downloadFailureMessage(error) };
      } finally {
        running.delete(fetchPath);
      }
    },
  };
}

export type WorkspaceDownloader = ReturnType<typeof createWorkspaceDownloader>;
