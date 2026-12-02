/**
 * 設定 → バックアップ → 会話 (`/settings/backup/conversations`) と、サイドバーの会話エクスポートの API。
 * エクスポートは一方向で、応答の ZIP は排他を保持したまま流す (docs/conversations-data.md)。
 */
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ConversationExport } from "../conversations/export-service";
import { DEFAULT_EXPORT_OPTIONS, type ExportOptions } from "../conversations/export-plan";
import { httpError, messageFor, sandboxFailureStatus, statusCodeOf } from "../http";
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
  return {
    includeAttachments: flag(c, "attachments", DEFAULT_EXPORT_OPTIONS.includeAttachments),
    includeWorkspaces: flag(c, "workspaces", DEFAULT_EXPORT_OPTIONS.includeWorkspaces),
    includeProjects: flag(c, "projects", DEFAULT_EXPORT_OPTIONS.includeProjects),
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

export function createConversationRoutes({ exporter, spaces }: { exporter: ConversationExport; spaces: SpaceStore }) {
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
  } as const;
}
