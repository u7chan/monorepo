/**
 * コメント投稿の承認カード。質問文、記録からの復元、マスクを持つ。承認の待機は SessionStore、投稿は
 * `github-comment-tool.ts` が持つ (docs/github-relay.md#コメントの投稿)。
 */
import { approvalAnswersOf } from "./ask-user-tool";
import type { GithubCommentPost } from "./github-relay/protocol";
import type { SecretMasker } from "./redact";
import {
  GithubCommentCardSchema,
  type AskUserAnswer,
  type AskUserQuestion,
  type GithubCommentCard,
  type GithubCommentPostState,
} from "./schema";
import { GITHUB_COMMENT_TOOL_NAME } from "./wait-total";

/** モデルに書かせない。承認は PIN を受ける専用の API だけが成立させる */
export const GITHUB_COMMENT_QUESTIONS: readonly AskUserQuestion[] = [
  {
    header: "コメント投稿の承認",
    question: "このコメントを GitHub に投稿しますか？",
    type: "choice",
    options: [{ label: "投稿する" }, { label: "やめる" }],
  },
];

/** ツール結果の `details`。カードを出さずに断った結果は `githubComment` を持たない */
export interface GithubCommentDetails {
  githubComment?: GithubCommentCard;
  answers?: AskUserAnswer[];
}

export interface GithubCommentRecord {
  questions: AskUserQuestion[];
  githubComment: GithubCommentCard;
  answers?: AskUserAnswer[];
}

export function githubCommentOf(
  toolName: string,
  details: unknown,
  masker: SecretMasker,
): GithubCommentRecord | undefined {
  if (toolName !== GITHUB_COMMENT_TOOL_NAME) return undefined;
  const parsed = GithubCommentCardSchema.safeParse((details as GithubCommentDetails | null | undefined)?.githubComment);
  if (!parsed.success) return undefined;
  const answers = approvalAnswersOf(details);
  return {
    questions: [...GITHUB_COMMENT_QUESTIONS],
    githubComment: maskCommentCard(parsed.data, masker),
    ...(answers === undefined ? {} : { answers }),
  };
}

export function commentCardOf(post: GithubCommentPost, sessionId: string): GithubCommentCard {
  return {
    publicationId: post.id,
    sessionId,
    repository: `${post.repository.owner}/${post.repository.repo}`,
    pullRequest: post.pullRequest,
    comments: post.items.map(({ body, replyTo }) => ({ body, replyTo })),
    expiresAt: Date.parse(post.expiresAt),
  };
}

/** 固定した後に登録された秘密値が、履歴の再表示で出るのを防ぐ */
export function maskCommentCard(card: GithubCommentCard, masker: SecretMasker): GithubCommentCard {
  const mask = (text: string): string => masker.mask(text);
  return {
    ...card,
    repository: mask(card.repository),
    pullRequest: { ...card.pullRequest, title: mask(card.pullRequest.title) },
    comments: card.comments.map(({ body, replyTo }) => ({
      body: mask(body),
      replyTo: replyTo && {
        ...replyTo,
        author: mask(replyTo.author),
        path: mask(replyTo.path),
        excerpt: mask(replyTo.excerpt),
      },
    })),
    ...(card.result === undefined ? {} : { result: maskCommentState(card.result, masker) }),
  };
}

export function maskCommentState(state: GithubCommentPostState, masker: SecretMasker): GithubCommentPostState {
  return {
    ...state,
    items: state.items.map((item) => ({ ...item, error: item.error === null ? null : masker.mask(item.error) })),
  };
}

const NOT_STARTED =
  "投稿が始まったかを確認できていません。時間をおいて、もう一度状態を確かめてください。始まらないまま期限が切れれば、投稿されません";

/** 承認の後の記録。`prepared` のままなら、投稿の指示が中継に届いたかが分からない */
export function commentStateOf(post: GithubCommentPost): GithubCommentPostState {
  if (post.stage === "prepared") return uniformCommentState(post.items.length, "needs_check", NOT_STARTED);
  return {
    finished: post.stage === "finished",
    items: post.items.map(({ status, url, error }) => ({ status, url, error })),
  };
}

export function uniformCommentState(
  count: number,
  status: "not_posted" | "needs_check",
  error: string,
): GithubCommentPostState {
  return { finished: true, items: Array.from({ length: count }, () => ({ status, url: null, error })) };
}
