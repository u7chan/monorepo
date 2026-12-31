import type { Context } from "hono";
import { messageFor, statusCodeOf } from "../http";
import type { CreateSecretBody, ReorderSecretsBody, UpdateSecretBody } from "../schema";
import type { SecretScopeResolver, SecretService } from "../secrets";

/**
 * 環境変数 API (client は `sessionId` のみ送り cwd はサーバー解決、secret 値は非返却、docs/secrets.md)。
 * `hc` の型推論を通すため `c.req.query("<name>")` はヘルパーへ渡さず handler 本体に直書きする。
 */
export function createSecretRoutes({ secrets, scope }: { secrets: SecretService; scope: SecretScopeResolver }) {
  const failure = (c: Context, error: unknown) => {
    const status = statusCodeOf(error) ?? 500;
    // 変更系の 503 (DB / master key) は「何も保存していない」ことも state で示す (既存の契約と同じ)
    if (status === 503) return c.json({ error: messageFor(error), state: "not_stored" as const }, 503);
    return c.json({ error: messageFor(error) }, status as 400);
  };

  return {
    list: async (c: Context) => {
      try {
        const sessionId = c.req.query("sessionId");
        return c.json(secrets.list(scope.resolve({ sessionId })));
      } catch (error) {
        return failure(c, error);
      }
    },

    detail: async (c: Context) => {
      try {
        const sessionId = c.req.query("sessionId");
        return c.json(secrets.detail(scope.resolve({ sessionId }), c.req.param("secretId") ?? ""));
      } catch (error) {
        return failure(c, error);
      }
    },

    create: async (c: Context, body: CreateSecretBody) => {
      try {
        const resolved = scope.resolve({ sessionId: body.sessionId });
        return c.json(secrets.create(resolved, { kind: body.kind, name: body.name, value: body.value }));
      } catch (error) {
        return failure(c, error);
      }
    },

    update: async (c: Context, body: UpdateSecretBody) => {
      try {
        const resolved = scope.resolve({ sessionId: body.sessionId });
        return c.json(secrets.updateValue(resolved, c.req.param("secretId") ?? "", body.value));
      } catch (error) {
        return failure(c, error);
      }
    },

    reorder: async (c: Context, body: ReorderSecretsBody) => {
      try {
        const resolved = scope.resolve({ sessionId: body.sessionId });
        return c.json(secrets.reorder(resolved, body.ids));
      } catch (error) {
        return failure(c, error);
      }
    },

    remove: async (c: Context) => {
      try {
        const sessionId = c.req.query("sessionId");
        return c.json(secrets.remove(scope.resolve({ sessionId }), c.req.param("secretId") ?? ""));
      } catch (error) {
        return failure(c, error);
      }
    },
  };
}
