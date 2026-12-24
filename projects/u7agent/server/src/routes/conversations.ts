/**
 * 設定 → バックアップ → 会話 (`/settings/backup/conversations`) と、サイドバーの会話エクスポートの API。
 * エクスポートは一方向で、応答の ZIP は排他を保持したまま流す (docs/conversations-data.md)。
 */
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ConversationDataLock } from "../conversations/data-lock";
import type { ConversationExport } from "../conversations/export-service";
import type { ConversationReset } from "../conversations/reset-service";
import { DEFAULT_EXPORT_OPTIONS, type ExportOptions } from "../conversations/export-plan";
import { httpError, messageFor, sandboxFailureStatus, statusCodeOf } from "../http";
import type { ConversationResetBody } from "../schema";
import { archiveContentDisposition } from "../sandbox/archive";
import type { SpaceStore } from "../spaces";
import { spaceIdOf } from "../spaces";

type ExportRequest = Parameters<ConversationExport["check"]>[0];

/** `true` / `false` 以外は 400。省略は既定値 (曖昧な真偽値をゆるく解釈しない) */
function flag(c: Context, name: string, fallback: boolean): boolean {
  const values = c.req.queries(name);
  if (values === undefined) return fallback;
  if (values.length !== 1 || (values[0] !== "true" && values[0] !== "false")) {
    throw httpError(400, `${name} は true または false で指定してください`);
  }
  return values[0] === "true";
}

function exportOptions(c: Context): ExportOptions {
  // 読み捨てると、更新前の画面で選んだフォルダが欠けた ZIP を、揃ったバックアップと取り違える
  if (flag(c, "projects", false)) {
    throw httpError(
      400,
      "過去のプロジェクトのフォルダは書き出せなくなりました。画面を再読み込みし、必要なファイルは 設定 → ファイル からダウンロードしてください",
    );
  }
  return {
    includeAttachments: flag(c, "attachments", DEFAULT_EXPORT_OPTIONS.includeAttachments),
    includeWorkspaces: flag(c, "workspaces", DEFAULT_EXPORT_OPTIONS.includeWorkspaces),
  };
}

function bulkRequest(c: Context, spaces: SpaceStore): ExportRequest {
  const options = exportOptions(c);
  const scope = c.req.query("scope");
  const spaceId = c.req.query("spaceId");
  if (scope === "all") {
    if (spaceId !== undefined) throw httpError(400, "scope=all では spaceId を指定できません");
    return { kind: "all", options };
  }
  if (scope === "space") {
    if (spaceId === undefined) throw httpError(400, "scope=space では spaceId が必要です");
    // 未知の ID は 404、書式の不正は 400 (削除中のスペースも 404)
    return { kind: "space", spaceId: spaces.require(spaceIdOf(spaceId)), options };
  }
  throw httpError(400, "scope は all または space で指定してください");
}

function sessionRequest(c: Context): ExportRequest {
  // `sessionSpaceGuard` が所属を確かめ済み。省略は既定スペース (追加スペースの会話は省略だと 404 になっている)
  return {
    kind: "session",
    id: c.req.param("id") ?? "",
    spaceId: spaceIdOf(c.req.query("spaceId")),
    options: exportOptions(c),
  };
}

function failure(c: Context, error: unknown) {
  const status = statusCodeOf(error) ?? sandboxFailureStatus(error);
  const code = (error as { code?: unknown }).code;
  const folders = (error as { folders?: unknown }).folders;
  return c.json(
    {
      error: messageFor(error),
      ...(typeof code === "string" ? { code } : {}),
      ...(Array.isArray(folders) ? { folders } : {}),
    },
    status as ContentfulStatusCode,
  );
}

/** 全削除の実行中に、会話・スペース・環境変数・サービス・共有に触れる変更系を断る入口 */
const RESET_BLOCKED_PREFIXES = ["/api/sessions", "/api/spaces", "/api/secrets", "/api/serve", "/api/shared-contents"];

export function resetBlockGuard(lock: ConversationDataLock): MiddlewareHandler {
  return async (c, next) => {
    const mutating = c.req.method !== "GET" && c.req.method !== "HEAD";
    const blocked = RESET_BLOCKED_PREFIXES.some(
      (prefix) => c.req.path === prefix || c.req.path.startsWith(`${prefix}/`),
    );
    if (lock.resetting && mutating && blocked) {
      return c.json({ error: "会話データを削除しています。完了してからやり直してください", code: "busy" }, 409);
    }
    await next();
  };
}

function resetQuery(c: Context): ConversationResetBody {
  const scope = c.req.query("scope");
  if (scope !== "all" && scope !== "space") throw httpError(400, "scope は all または space で指定してください");
  const spaceId = c.req.query("spaceId");
  return {
    scope,
    ...(spaceId === undefined ? {} : { spaceId }),
    deleteSpaces: flag(c, "deleteSpaces", false),
  };
}

export function createConversationRoutes({
  exporter,
  resetter,
  spaces,
}: {
  exporter: ConversationExport;
  resetter: ConversationReset;
  spaces: SpaceStore;
}) {
  const check = async (c: Context, request: () => ExportRequest) => {
    try {
      return c.json(await exporter.check(request(), c.req.raw.signal));
    } catch (error) {
      return failure(c, error);
    }
  };
  const download = async (c: Context, request: () => ExportRequest) => {
    try {
      const { body, fileName } = await exporter.exportZip(request(), c.req.raw.signal);
      return c.body(body, 200, {
        "Content-Type": "application/zip",
        "Content-Disposition": archiveContentDisposition(fileName),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
    } catch (error) {
      // 失敗の応答は添付にしない (ブラウザが JSON を .zip として保存しないため)
      return failure(c, error);
    }
  };
  return {
    exportCheck: (c: Context) => check(c, () => bulkRequest(c, spaces)),
    exportZip: (c: Context) => download(c, () => bulkRequest(c, spaces)),
    sessionExportCheck: (c: Context) => check(c, () => sessionRequest(c)),
    sessionExportZip: (c: Context) => download(c, () => sessionRequest(c)),
    resetCheck: async (c: Context) => {
      try {
        return c.json(await resetter.check(resetQuery(c)));
      } catch (error) {
        return failure(c, error);
      }
    },
    /**
     * 全削除。前提の 503 (会話ストア・サンドボックス・機能) は、何も消していないことを `state: "not_stored"` で示す。
     * app.ts の onError には載せず、ここで返す (消し始めた後の失敗は 200 の `complete: false` で返るため、混ざらない)。
     */
    reset: async (c: Context, body: ConversationResetBody) => {
      try {
        return c.json(await resetter.reset(body));
      } catch (error) {
        if (statusCodeOf(error) === 503) return c.json({ error: messageFor(error), state: "not_stored" as const }, 503);
        return failure(c, error);
      }
    },
  } as const;
}
