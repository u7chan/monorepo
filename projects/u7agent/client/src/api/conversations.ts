/**
 * 会話データ (エクスポート・全削除) の API。ZIP は `<a download>` で保存するため URL だけを組み立て、
 * 見積りと全削除は JSON で読む。会話単位の URL は常に `spaceId` を付ける (省略は既定スペース扱いで、追加スペースの会話は 404 になる)。
 */
import { read } from "./http";
import type {
  ConversationExportCheck,
  ConversationResetBody,
  ConversationResetCheck,
  ConversationResetResult,
} from "../types";

/** 一括エクスポートの範囲 */
export type ConversationExportScope = { kind: "all" } | { kind: "space"; spaceId: string };

/** 含めるカテゴリ。サーバーの既定 (添付・作業フォルダ ON、過去のプロジェクト OFF) と同じ値を画面の初期値にする */
export interface ConversationExportOptions {
  attachments: boolean;
  workspaces: boolean;
  projects: boolean;
}

const url = (path: string, params: URLSearchParams): string => `${location.origin}${path}?${params.toString()}`;

function exportParams(options: ConversationExportOptions, base: Record<string, string> = {}): URLSearchParams {
  const params = new URLSearchParams(base);
  params.set("attachments", String(options.attachments));
  params.set("workspaces", String(options.workspaces));
  params.set("projects", String(options.projects));
  return params;
}

function bulkParams(scope: ConversationExportScope, options: ConversationExportOptions): URLSearchParams {
  return exportParams(options, scope.kind === "all" ? { scope: "all" } : { scope: "space", spaceId: scope.spaceId });
}

export const getConversationExportCheck = (scope: ConversationExportScope, options: ConversationExportOptions) =>
  read<ConversationExportCheck>(fetch(url("/api/conversations/export/check", bulkParams(scope, options))));

export const conversationExportUrl = (scope: ConversationExportScope, options: ConversationExportOptions): string =>
  url("/api/conversations/export", bulkParams(scope, options));

const sessionPath = (sessionId: string, suffix: string) => `/api/sessions/${encodeURIComponent(sessionId)}/${suffix}`;

export const getSessionExportCheck = (sessionId: string, spaceId: string, options: ConversationExportOptions) =>
  read<ConversationExportCheck>(fetch(url(sessionPath(sessionId, "export/check"), exportParams(options, { spaceId }))));

export const sessionExportUrl = (sessionId: string, spaceId: string, options: ConversationExportOptions): string =>
  url(sessionPath(sessionId, "export"), exportParams(options, { spaceId }));

function resetParams(body: ConversationResetBody): URLSearchParams {
  const params = new URLSearchParams({ scope: body.scope });
  if (body.spaceId !== undefined) params.set("spaceId", body.spaceId);
  params.set("deleteSpaces", String(body.deleteSpaces === true));
  return params;
}

export const getConversationResetCheck = (body: ConversationResetBody) =>
  read<ConversationResetCheck>(fetch(url("/api/conversations/reset/check", resetParams(body))));

/** 全削除。変更系なので同一オリジンのみ (ブラウザが `Origin` を付ける) */
export const resetConversations = (body: ConversationResetBody) =>
  read<ConversationResetResult>(
    fetch(`${location.origin}/api/conversations/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
