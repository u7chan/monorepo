import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { GithubPublishService } from "../github-publish";
import { messageFor, statusCodeOf } from "../http";
import type {
  ApproveGithubPullRequestBody,
  DeclineGithubPullRequestBody,
  GithubPinBody,
  GithubSettingsErrorCode,
  UpdateSessionGithubPublishBody,
} from "../schema";
import type { SessionRecord } from "../session-record";
import type { SessionStore } from "../sessions";

/** 会話からの PR 作成の API。PIN は受け取るだけで、応答にも会話にも残さない */
export function createGithubPublishRoutes({
  githubPublish,
  store,
}: {
  githubPublish: GithubPublishService;
  store: SessionStore;
}) {
  const respond = async <T extends object>(c: Context, run: () => Promise<T>) => {
    try {
      return c.json(await run(), 200);
    } catch (error) {
      const status = statusCodeOf(error);
      const { code } = error as { code?: GithubSettingsErrorCode };
      if (status === 500) throw error;
      return c.json(
        { error: messageFor(error), ...(code === undefined ? {} : { code }) },
        status as Exclude<ContentfulStatusCode, 200>,
      );
    }
  };
  const withRecord = async <T extends object>(c: Context, run: (record: SessionRecord) => Promise<T>) => {
    const record = await store.resolve(c.req.param("id") ?? "");
    if (!record) return c.json({ error: "Session not found" }, 404);
    return respond(c, () => run(record));
  };
  const publicationId = (c: Context) => c.req.param("publicationId") ?? "";

  return {
    repositories: (c: Context) => respond(c, () => githubPublish.repositories(c.req.raw.signal)),
    setEnabled: (c: Context, { enabled }: UpdateSessionGithubPublishBody) =>
      withRecord(c, async (record) => {
        await githubPublish.setEnabled(record, enabled);
        return { sessionId: record.id, githubPublish: record.githubGrant !== undefined };
      }),
    diff: async (c: Context) => {
      const record = await store.resolve(c.req.param("id") ?? "");
      const diff = record && store.pullRequestDiff(record, c.req.param("toolCallId") ?? "", publicationId(c));
      return diff === undefined ? c.json({ error: "承認待ちの差分がありません" }, 404) : c.json({ diff }, 200);
    },
    approve: (c: Context, body: ApproveGithubPullRequestBody) =>
      withRecord(c, async (record) => {
        await githubPublish.approve(record, c.req.param("toolCallId") ?? "", body);
        return { ok: true };
      }),
    decline: (c: Context, body: DeclineGithubPullRequestBody) =>
      withRecord(c, async (record) => {
        githubPublish.decline(record, c.req.param("toolCallId") ?? "", body);
        return { ok: true };
      }),
    state: (c: Context) => respond(c, () => githubPublish.state(publicationId(c))),
    check: (c: Context) => respond(c, () => githubPublish.check(publicationId(c))),
    commentState: (c: Context) => respond(c, () => githubPublish.commentState(publicationId(c))),
    checkComments: (c: Context) => respond(c, () => githubPublish.checkComments(publicationId(c))),
    reviewState: (c: Context) => respond(c, () => githubPublish.reviewState(publicationId(c))),
    checkReview: (c: Context) => respond(c, () => githubPublish.checkReview(publicationId(c))),
    issueState: (c: Context) => respond(c, () => githubPublish.issueState(publicationId(c))),
    checkIssue: (c: Context) => respond(c, () => githubPublish.checkIssue(publicationId(c))),
    retry: (c: Context, { pin }: GithubPinBody) =>
      withRecord(c, (record) => githubPublish.retry(record, publicationId(c), pin)),
  };
}
