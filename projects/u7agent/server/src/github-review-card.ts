/**
 * レビュー投稿の承認カード。質問文、記録からの復元、マスクを持つ。承認の待機は SessionStore、投稿は
 * `github-review-tool.ts` が持つ (docs/github-relay.md#レビューの投稿)。
 */
import { approvalAnswersOf } from "./ask-user-tool";
import { POST_NOT_STARTED } from "./github-comment-card";
import { maskDiff } from "./github-diff-mask";
import type { GithubReviewPost } from "./github-relay/protocol";
import type { SecretMasker } from "./redact";
import {
  GithubReviewCardSchema,
  type AskUserAnswer,
  type AskUserQuestion,
  type GithubReviewCard,
  type GithubReviewPostState,
} from "./schema";
import { GITHUB_REVIEW_TOOL_NAME } from "./wait-total";

/** モデルに書かせない。承認は PIN を受ける専用の API だけが成立させる */
export const GITHUB_REVIEW_QUESTIONS: readonly AskUserQuestion[] = [
  {
    header: "レビュー投稿の承認",
    question: "このレビューを GitHub に投稿しますか？",
    type: "choice",
    options: [{ label: "投稿する" }, { label: "やめる" }],
  },
];

export interface GithubReviewRecord {
  questions: AskUserQuestion[];
  githubReview: GithubReviewCard;
  answers?: AskUserAnswer[];
}

/** カードを出さずに断った結果の `details` は `githubReview` を持たない */
export function githubReviewOf(
  toolName: string,
  details: unknown,
  masker: SecretMasker,
): GithubReviewRecord | undefined {
  if (toolName !== GITHUB_REVIEW_TOOL_NAME) return undefined;
  const parsed = GithubReviewCardSchema.safeParse(
    (details as { githubReview?: unknown } | null | undefined)?.githubReview,
  );
  if (!parsed.success) return undefined;
  const answers = approvalAnswersOf(details);
  return {
    questions: [...GITHUB_REVIEW_QUESTIONS],
    githubReview: maskReviewCard(parsed.data, masker),
    ...(answers === undefined ? {} : { answers }),
  };
}

export function reviewCardOf(post: GithubReviewPost, sessionId: string): GithubReviewCard {
  return {
    publicationId: post.id,
    sessionId,
    repository: `${post.repository.owner}/${post.repository.repo}`,
    pullRequest: post.pullRequest,
    commitOid: post.commitOid,
    body: post.body,
    comments: post.comments,
    expiresAt: Date.parse(post.expiresAt),
  };
}

/** 固定した後に登録された秘密値が、履歴の再表示で出るのを防ぐ */
export function maskReviewCard(card: GithubReviewCard, masker: SecretMasker): GithubReviewCard {
  const mask = (text: string): string => masker.mask(text);
  return {
    ...card,
    repository: mask(card.repository),
    pullRequest: { ...card.pullRequest, title: mask(card.pullRequest.title) },
    body: mask(card.body),
    comments: card.comments.map((item) => ({
      ...item,
      path: mask(item.path),
      excerpt: maskDiff(item.excerpt, masker),
      body: mask(item.body),
    })),
    ...(card.result === undefined ? {} : { result: maskReviewState(card.result, masker) }),
  };
}

export const maskReviewState = (state: GithubReviewPostState, masker: SecretMasker): GithubReviewPostState => ({
  ...state,
  error: state.error === null ? null : masker.mask(state.error),
});

/** 承認の後の記録。`waiting` のままなら、投稿の指示が中継に届いたかが分からない */
export function reviewStateOf({ status, url, error }: GithubReviewPost): GithubReviewPostState {
  return status === "waiting" ? { status: "needs_check", url: null, error: POST_NOT_STARTED } : { status, url, error };
}
