import type { Context } from "hono";

/**
 * 変更系 API の Origin / Fetch Metadata 検査 (`X-Forwarded-*` から許可オリジンは増やさない)。
 * TLS 終端配下でも移行期の直通ポート操作を壊さないよう、`appOrigin` 設定後も自身 origin を許す。
 */
export function mutationOriginGuard(appOrigin?: string) {
  return async (c: Context, next: () => Promise<void>) => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) return next();

    const origin = c.req.header("origin");
    const site = c.req.header("sec-fetch-site");
    // Vite の proxy は外部 Host を保持する。転送ヘッダから別の許可オリジンを組まない。
    const targetOrigin = new URL(c.req.url).origin;
    // appOrigin が未設定なら undefined との比較は常に不一致なので、現行の「リクエスト自身の origin だけ」に戻る
    const allowed = origin === targetOrigin || origin === appOrigin;
    if ((origin !== undefined && !allowed) || (site !== undefined && site !== "same-origin")) {
      return c.json({ error: "Cross-origin mutations are forbidden" }, 403);
    }
    // Origin / Fetch Metadata の無い curl 等は許可する。これは認証ではない。
    await next();
  };
}

/**
 * Git 設定 API 専用の same-origin 限定検査 (全会話の commit identity に影響するためヘッダなしも拒否)。
 * 認証の代替ではなく defense-in-depth (`docs/sandbox.md#git-identity`)。
 */
export function sameOriginOnlyGuard(appOrigin?: string) {
  return async (c: Context, next: () => Promise<void>) => {
    const origin = c.req.header("origin");
    const site = c.req.header("sec-fetch-site");
    const targetOrigin = new URL(c.req.url).origin;
    const originAllowed = origin !== undefined && (origin === targetOrigin || origin === appOrigin);
    if (!originAllowed && site !== "same-origin") {
      return c.json({ error: "Same-origin request required" }, 403);
    }
    await next();
  };
}
