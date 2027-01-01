import { z } from "zod";
import { GithubPinBodySchema } from "./settings";

const GithubPersonSchema = z.object({ name: z.string(), email: z.string() });

/**
 * 承認した後の公開の状態。意味は server/src/github-relay/protocol.ts の段階と同じで、`prepared` だけは
 * 承認の後には出ない
 */
export const GithubPublicationStateSchema = z.object({
  stage: z.enum(["pushing", "pushed", "creating_pull_request", "completed", "failed", "needs_check"]),
  pullRequest: z.object({ number: z.number().int().positive(), url: z.string() }).nullable(),
  /** 完了していない理由と対処 */
  error: z.string().nullable(),
  /** 確認した内容のコミットが、GitHub にあることを確かめた */
  published: z.boolean(),
  /** 中継が PR の作成だけのやり直しを受け付けるか */
  retryable: z.boolean(),
});
export type GithubPublicationState = z.infer<typeof GithubPublicationStateSchema>;

/**
 * PR 作成の承認カード。中継が固定した内容だけを載せ、差分は大きいので別に取得する。待機の記録と
 * ツール結果の `details` が同じ形を持ち、ライブ・resync・履歴がここから描く
 */
export const GithubPullRequestCardSchema = z.object({
  publicationId: z.uuid(),
  /** 承認を求めた会話。分岐で複製されたカードと区別する */
  sessionId: z.string(),
  /** `owner/repo` */
  repository: z.string(),
  base: z.string(),
  defaultBranch: z.string(),
  branch: z.string(),
  commit: z.object({
    oid: z.string(),
    message: z.string(),
    author: GithubPersonSchema,
    committer: GithubPersonSchema,
  }),
  files: z.array(
    z.object({
      path: z.string(),
      status: z.enum(["added", "modified", "deleted"]),
      oldMode: z.string(),
      newMode: z.string(),
      additions: z.number().int(),
      deletions: z.number().int(),
    }),
  ),
  title: z.string(),
  body: z.string(),
  /** 作成済みの PR への追加のときの宛先。`title` はその PR の今の題名で、`body` は空になる */
  target: z.object({ number: z.number().int().positive(), url: z.string() }).optional(),
  /** 作業フォルダに、コミットに含まれない変更が残っている */
  uncommittedChanges: z.boolean(),
  expiresAt: z.number(),
  /** 承認した後の状態。待機中と「やめる」では載らない */
  result: GithubPublicationStateSchema.optional(),
  /** 回答の前に承認が無効になった理由 */
  ended: z.enum(["off", "expired", "stopped"]).optional(),
});
export type GithubPullRequestCard = z.infer<typeof GithubPullRequestCardSchema>;

/** 回答する候補も指定する。古いカードの要求を、入れ替わった別の候補への回答にしない */
export const DeclineGithubPullRequestBodySchema = z.object({ publicationId: z.uuid() });
export type DeclineGithubPullRequestBody = z.infer<typeof DeclineGithubPullRequestBodySchema>;
export const ApproveGithubPullRequestBodySchema = GithubPinBodySchema.extend({ publicationId: z.uuid() });
export type ApproveGithubPullRequestBody = z.infer<typeof ApproveGithubPullRequestBodySchema>;

export const GithubDiffResponseSchema = z.object({ diff: z.string() });
export type GithubDiffResponse = z.infer<typeof GithubDiffResponseSchema>;

export const GithubRepositoriesResponseSchema = z.object({
  repositories: z.array(z.object({ name: z.string(), defaultBranch: z.string() })),
});
export type GithubRepositoriesResponse = z.infer<typeof GithubRepositoriesResponseSchema>;

/** 会話ごとの「GitHub への PR 作成」。通信モードと同じく、実行中でも切り替えられる */
export const UpdateSessionGithubPublishBodySchema = z.object({ enabled: z.boolean() });
export type UpdateSessionGithubPublishBody = z.infer<typeof UpdateSessionGithubPublishBodySchema>;
export const SessionGithubPublishResponseSchema = z.object({ sessionId: z.string(), githubPublish: z.boolean() });
export type SessionGithubPublishResponse = z.infer<typeof SessionGithubPublishResponseSchema>;
