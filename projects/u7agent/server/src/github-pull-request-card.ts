/**
 * PR 作成の承認カード。質問文、記録からの復元、マスクを持つ。承認の待機は SessionStore、公開は
 * `github-pull-request-tool.ts` が持つ (docs/github-relay.md#会話からの利用)。
 */
import { parseAskUserAnswers } from "./ask-user-tool";
import type { GithubPublication } from "./github-relay/protocol";
import type { SecretMasker } from "./redact";
import {
  GithubPullRequestCardSchema,
  type AskUserAnswer,
  type AskUserQuestion,
  type GithubPublicationState,
  type GithubPullRequestCard,
} from "./schema";
import { GITHUB_PULL_REQUEST_TOOL_NAME } from "./wait-total";

/** モデルに書かせない。承認は PIN を受ける専用の API だけが成立させる */
const GITHUB_PULL_REQUEST_QUESTIONS: readonly AskUserQuestion[] = [
  {
    header: "PR 作成の承認",
    question: "この内容で GitHub に PR を作りますか？",
    type: "choice",
    options: [{ label: "PR を作る" }, { label: "やめる" }],
  },
];

const GITHUB_PUSH_QUESTIONS: readonly AskUserQuestion[] = [
  {
    header: "PR への追加の承認",
    question: "このコミットを、作成済みの PR に追加しますか？",
    type: "choice",
    options: [{ label: "PR に追加" }, { label: "やめる" }],
  },
];

export function pullRequestQuestions({ target }: Pick<GithubPullRequestCard, "target">): readonly AskUserQuestion[] {
  return target ? GITHUB_PUSH_QUESTIONS : GITHUB_PULL_REQUEST_QUESTIONS;
}

/** ツール結果の `details`。カードを出さずに断った結果は `pullRequest` を持たない */
export interface GithubPullRequestDetails {
  pullRequest?: GithubPullRequestCard;
  answers?: AskUserAnswer[];
}

export interface GithubPullRequestRecord {
  questions: AskUserQuestion[];
  pullRequest: GithubPullRequestCard;
  answers?: AskUserAnswer[];
}

export function githubPullRequestOf(
  toolName: string,
  details: unknown,
  masker: SecretMasker,
): GithubPullRequestRecord | undefined {
  if (toolName !== GITHUB_PULL_REQUEST_TOOL_NAME) return undefined;
  const parsed = GithubPullRequestCardSchema.safeParse(
    (details as GithubPullRequestDetails | null | undefined)?.pullRequest,
  );
  if (!parsed.success) return undefined;
  const answers = parseAskUserAnswers(details)?.map(({ index, approval }) => ({
    index,
    ...(approval === undefined ? {} : { approval }),
  }));
  return {
    questions: [...pullRequestQuestions(parsed.data)],
    pullRequest: maskPullRequestCard(parsed.data, masker),
    ...(answers === undefined ? {} : { answers }),
  };
}

/** 固定した後に登録された秘密値が、履歴の再表示で出るのを防ぐ */
export function maskPullRequestCard(card: GithubPullRequestCard, masker: SecretMasker): GithubPullRequestCard {
  const mask = (text: string): string => masker.mask(text);
  const person = ({ name, email }: { name: string; email: string }) => ({ name: mask(name), email: mask(email) });
  return {
    ...card,
    repository: mask(card.repository),
    base: mask(card.base),
    defaultBranch: mask(card.defaultBranch),
    commit: {
      oid: card.commit.oid,
      message: mask(card.commit.message),
      author: person(card.commit.author),
      committer: person(card.commit.committer),
    },
    files: card.files.map((file) => ({ ...file, path: mask(file.path) })),
    title: mask(card.title),
    body: mask(card.body),
    ...(card.result === undefined ? {} : { result: maskPublicationState(card.result, masker) }),
  };
}

export function maskPublicationState(state: GithubPublicationState, masker: SecretMasker): GithubPublicationState {
  return { ...state, error: state.error === null ? null : masker.mask(state.error) };
}

const NOT_STARTED =
  "公開が始まったかを確認できていません。時間をおいて、もう一度状態を確かめてください。始まらないまま期限が切れれば、公開されません";

/** 承認の後の記録。`prepared` のままなら、公開の指示が中継に届いたかが分からない */
export function publicationStateOf(publication: GithubPublication): GithubPublicationState {
  const { stage, pullRequest, error, published } = publication;
  if (stage === "prepared") {
    return { stage: "needs_check", pullRequest, error: NOT_STARTED, published, retryable: false };
  }
  // すでに PR があるときは、GitHub で確かめてもらう
  const retryable = (stage === "pushed" || stage === "needs_check") && pullRequest === null;
  return { stage, pullRequest, error, published, retryable };
}
