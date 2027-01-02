/**
 * 文章を GitHub へ投稿するツールの、承認から結果までの流れ。カードの形と文言だけがツールごとに違う
 * (docs/github-relay.md#承認)。
 */
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { runApproved } from "./github-approved-run";
import {
  GITHUB_BLOCKED_TEXT,
  GithubApprovalEndedError,
  type GithubApprovalCard,
  type GithubPullRequestHost,
} from "./github-pull-request-tool";
import type { AskUserAnswer, AskUserQuestion, GithubPullRequestCard } from "./schema";

type ToolResult = Awaited<ReturnType<ToolDefinition["execute"]>>;

const DECLINED_TEXT =
  "ユーザーが投稿をやめました。GitHub へは何も投稿していません。ユーザーの新しい指示があるまで、求め直さないでください。";
export const POST_ENDED_TEXT = {
  off: "「GitHub 連携」がオフになったため、承認待ちを終えました。GitHub へは何も投稿していません。",
  expired:
    "承認の期限が切れました。GitHub へは何も投稿していません。ユーザーに声をかけてから、もう一度呼び出してください。",
  stopped: "停止したため、GitHub へは何も投稿していません。",
};
const DETACHED_TEXT =
  "停止したため、完了を待たずに終わりました。投稿の処理は続いています。同じ内容で呼び直さず、承認カードで結果を確かめるようユーザーに伝えてください。";

export const postToolResult = (text: string, details: object = {}, isError = false): ToolResult => ({
  content: [{ type: "text", text }],
  details,
  ...(isError ? { isError: true } : {}),
});

export interface PostApproval<P, S, C> {
  host: GithubPullRequestHost;
  sessionId: string;
  toolCallId: string;
  grant: object;
  signal: AbortSignal | undefined;
  post: P;
  questions: readonly AskUserQuestion[];
  card: C;
  /** ツールごとの項目名を付ける */
  wrap: (card: C) => GithubApprovalCard;
  maskCard: (card: C) => C;
  onApproved: () => void;
  execute: () => Promise<P>;
  read: () => Promise<P>;
  cancel: () => Promise<void>;
  phaseOf: (post: P) => "prepared" | "running" | "finished";
  stateOf: (post: P) => S;
  /** 中継の記録を読めないまま終わったときの状態 */
  unread: (status: "waiting" | "not_posted" | "needs_check", error: string | null) => S;
  resultOf: (state: S, card: C) => { text: string; failed: boolean };
}

export async function runPostApproval<
  P extends { id: string; repository: { id: number } },
  S,
  C extends { result?: S | undefined; ended?: GithubPullRequestCard["ended"] },
>(approval: PostApproval<P, S, C>): Promise<ToolResult> {
  const { host, sessionId, toolCallId, post, wrap, signal } = approval;
  const { sessions, masker } = host;
  const source = `github:${post.repository.id}`;
  let card = approval.maskCard(approval.card);
  const blocked = sessions.publishBlockOf(sessionId, source);
  if (blocked) return postToolResult(GITHUB_BLOCKED_TEXT[blocked], {}, true);
  let answers: AskUserAnswer[];
  try {
    const request = { questions: approval.questions, card: wrap(card), source, grant: approval.grant };
    answers = await sessions.askApproval(sessionId, toolCallId, request, signal);
  } catch (error) {
    const ended = error instanceof GithubApprovalEndedError ? error.reason : "stopped";
    return postToolResult(POST_ENDED_TEXT[ended], { ...wrap({ ...card, ended }), answers: [] }, true);
  }
  if (answers[0]?.approval !== true) return postToolResult(DECLINED_TEXT, { ...wrap(card), answers });
  approval.onApproved();
  const settle = (result: S) => {
    card = approval.maskCard({ ...card, result });
  };
  // 承認の受理から投稿の指示までの間に待たない。後から来たオフや停止は、投稿の開始より後になる
  const run = await runApproved({
    execute: approval.execute,
    read: approval.read,
    cancel: approval.cancel,
    phaseOf: approval.phaseOf,
    onProgress: (value) => {
      settle(approval.stateOf(value));
      sessions.updateCard(sessionId, toolCallId, wrap(card));
    },
    masker,
    signal,
    pollMs: host.pollMs,
  });
  if (run.outcome === "detached") {
    settle(run.value ? approval.stateOf(run.value) : approval.unread("waiting", null));
    return postToolResult(DETACHED_TEXT, { ...wrap(card), answers }, true);
  }
  const result =
    run.outcome === "finished"
      ? approval.stateOf(run.value)
      : run.outcome === "not_started"
        ? approval.unread("not_posted", `${run.reason}。GitHub へは何も投稿していません`)
        : approval.unread("needs_check", `${run.reason}。中継に届かず、投稿できたかを確認できていません`);
  settle(result);
  const { text, failed } = approval.resultOf(result, card);
  return postToolResult(masker.mask(text), { ...wrap(card), answers }, failed);
}
