import type { Context } from "hono";
import { messageFor, statusCodeOf } from "../http";
import type { GithubSettingsService } from "../github-settings";
import type {
  CompleteGithubManifestBody,
  GithubPinBody,
  GithubSettingsErrorCode,
  PutGithubAppBody,
  PutGithubPublishBody,
  SetGithubPinBody,
} from "../schema";

/** 設定 → GitHub の API。秘密鍵と PIN は受け取るだけで、どの応答にも載せない */
export function createGithubSettingsRoutes({ githubSettings }: { githubSettings: GithubSettingsService }) {
  const respond = async <T extends object>(c: Context, run: () => T | Promise<T>) => {
    try {
      return c.json(await run(), 200);
    } catch (error) {
      const status = statusCodeOf(error);
      const { code } = error as { code?: GithubSettingsErrorCode };
      const body = { error: messageFor(error), ...(code === undefined ? {} : { code }) };
      if (status === 503) return c.json({ ...body, state: "not_stored" as const }, 503);
      if (status === 400 || status === 403 || status === 409 || status === 429 || status === 502 || status === 504) {
        return c.json(body, status);
      }
      throw error;
    }
  };

  return {
    get: (c: Context) => c.json(githubSettings.settings()),
    setPin: (c: Context, body: SetGithubPinBody) => respond(c, () => githubSettings.setPin(body)),
    putApp: (c: Context, body: PutGithubAppBody) => respond(c, () => githubSettings.putApp(body)),
    deleteApp: (c: Context, body: GithubPinBody) => respond(c, () => githubSettings.deleteApp(body.pin)),
    setPublishEnabled: (c: Context, body: PutGithubPublishBody) =>
      respond(c, () => githubSettings.setPublishEnabled(body)),
    startManifest: (c: Context, body: GithubPinBody) =>
      respond(c, () => {
        const origin = c.req.header("origin");
        // 同一オリジンの検査を通った値だけを、GitHub からの戻り先にする
        if (!origin) throw Object.assign(new Error("Same-origin request required"), { statusCode: 403 });
        return githubSettings.startManifest({ pin: body.pin, origin });
      }),
    completeManifest: (c: Context, body: CompleteGithubManifestBody) =>
      respond(c, () => githubSettings.completeManifest(body)),
    check: (c: Context) => respond(c, () => githubSettings.check(c.req.raw.signal)),
  };
}
