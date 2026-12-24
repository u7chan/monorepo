import type { MiddlewareHandler } from "hono";
import { httpError } from "./http";
import type { SessionStore } from "./sessions";
import type { SpaceStore } from "./spaces";

export function sessionSpaceGuard(spaces: SpaceStore, store: SessionStore): MiddlewareHandler {
  return async (c, next) => {
    const spaceId = spaces.require(c.req.query("spaceId"));
    const segment = c.req.path.split("/")[3];
    let id = "";
    try {
      id = decodeURIComponent(segment ?? "");
    } catch {
      throw httpError(404, "Session not found");
    }
    const owner = store.spaceOfId(id);
    if (id && (owner !== undefined || spaceId !== "default") && owner !== spaceId)
      throw httpError(404, "Session not found");
    await next();
  };
}

export function spaceContextGuard(spaces: SpaceStore, store: SessionStore): MiddlewareHandler {
  return async (c, next) => {
    const path = c.req.path;
    const creation = path === "/api/sessions" && c.req.method === "POST";
    const preview = path === "/api/skills/session";
    const secrets = path === "/api/secrets" || path.startsWith("/api/secrets/");
    const serve = ["/api/serve/status", "/api/serve/start", "/api/serve/stop"].includes(path);
    if (!creation && path !== "/api/sessions" && !preview && !secrets && !serve) {
      await next();
      return;
    }
    let parsed: unknown = {};
    if (creation || ((secrets || serve) && ["POST", "PUT"].includes(c.req.method))) {
      try {
        parsed = await c.req.json();
      } catch {
        throw httpError(400, "Request body must be valid JSON");
      }
    }
    const body =
      parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    // 読み捨てると、更新前の画面が指定した作業先とは別のフォルダに会話を作ってしまう
    if (creation && "projectId" in body) {
      throw httpError(400, "プロジェクトは廃止されました。画面を再読み込みしてから、もう一度送信してください");
    }
    const spaceId = spaces.require(creation ? body.spaceId : c.req.query("spaceId"));
    const sessionId = body.sessionId ?? c.req.query("sessionId");
    const id = typeof sessionId === "string" ? sessionId.trim() : "";
    const owner = store.spaceOfId(id);
    if ((secrets || serve) && id && (owner !== undefined || spaceId !== "default") && owner !== spaceId) {
      throw httpError(404, "Session not found");
    }
    await next();
  };
}
