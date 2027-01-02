/**
 * Issue の起票と更新の承認カード。質問文、記録からの復元、マスクを持つ。承認の待機は SessionStore、書き込みは
 * `github-issue-tool.ts` が持つ (docs/github-relay.md#issue-の起票と更新)。
 */
import { approvalAnswersOf } from "./ask-user-tool";
import { POST_NOT_STARTED } from "./github-comment-card";
import { maskText } from "./github-diff-mask";
import type { GithubIssuePost } from "./github-relay/protocol";
import type { SecretMasker } from "./redact";
import {
  GithubIssueCardSchema,
  type AskUserAnswer,
  type AskUserQuestion,
  type GithubIssueCard,
  type GithubIssuePostState,
} from "./schema";
import { GITHUB_ISSUE_TOOL_NAME } from "./wait-total";

/** モデルに書かせない。承認は PIN を受ける専用の API だけが成立させる */
export function issueQuestionsOf({ issue }: Pick<GithubIssueCard, "issue">): AskUserQuestion[] {
  return [
    {
      header: issue ? "Issue 更新の承認" : "Issue 起票の承認",
      question: issue ? "GitHub の Issue をこの内容に更新しますか？" : "この Issue を GitHub に起票しますか？",
      type: "choice",
      options: [{ label: issue ? "更新する" : "起票する" }, { label: "やめる" }],
    },
  ];
}

export interface GithubIssueRecord {
  questions: AskUserQuestion[];
  githubIssue: GithubIssueCard;
  answers?: AskUserAnswer[];
}

/** カードを出さずに断った結果の `details` は `githubIssue` を持たない */
export function githubIssueOf(toolName: string, details: unknown, masker: SecretMasker): GithubIssueRecord | undefined {
  if (toolName !== GITHUB_ISSUE_TOOL_NAME) return undefined;
  const parsed = GithubIssueCardSchema.safeParse(
    (details as { githubIssue?: unknown } | null | undefined)?.githubIssue,
  );
  if (!parsed.success) return undefined;
  const answers = approvalAnswersOf(details);
  return {
    questions: issueQuestionsOf(parsed.data),
    githubIssue: maskIssueCard(parsed.data, masker),
    ...(answers === undefined ? {} : { answers }),
  };
}

export function issueCardOf(post: GithubIssuePost, sessionId: string): GithubIssueCard {
  const { issue, title, body, labels, state, before } = post;
  return {
    publicationId: post.id,
    sessionId,
    repository: `${post.repository.owner}/${post.repository.repo}`,
    issue,
    title,
    body,
    labels,
    state,
    before,
    expiresAt: Date.parse(post.expiresAt),
  };
}

/** 固定した後に登録された秘密値が、履歴の再表示で出るのを防ぐ */
export function maskIssueCard(card: GithubIssueCard, masker: SecretMasker): GithubIssueCard {
  const mask = (text: string): string => maskText(text, masker);
  const maskOptional = (text: string | null) => (text === null ? null : mask(text));
  return {
    ...card,
    repository: mask(card.repository),
    issue: card.issue && { ...card.issue, title: mask(card.issue.title) },
    title: maskOptional(card.title),
    body: maskOptional(card.body),
    labels: card.labels?.map(mask) ?? null,
    before: card.before && {
      ...card.before,
      title: mask(card.before.title),
      body: mask(card.before.body),
      labels: card.before.labels.map(mask),
    },
    ...(card.result === undefined ? {} : { result: maskIssueState(card.result, masker) }),
  };
}

export const maskIssueState = (state: GithubIssuePostState, masker: SecretMasker): GithubIssuePostState => ({
  ...state,
  error: state.error === null ? null : masker.mask(state.error),
});

/** 承認の後の記録。`waiting` のままなら、書き込みの指示が中継に届いたかが分からない */
export function issueStateOf({ status, url, error }: GithubIssuePost): GithubIssuePostState {
  return status === "waiting" ? { status: "needs_check", url: null, error: POST_NOT_STARTED } : { status, url, error };
}
