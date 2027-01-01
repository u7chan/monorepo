/** レビュー投稿の承認カードの文言・導出（契約は docs/github-relay.md#レビューの投稿） */
import type { GithubReviewCard, GithubReviewPostState } from "../types";
import type { ToolCard } from "./chatTypes";
import { COMMENT_PUBLIC_NOTE, POST_ENDED } from "./githubComment";
import type { PublishTone } from "./publishApproval";

export const REVIEW_PUBLIC_NOTE = `${COMMENT_PUBLIC_NOTE}判定は付けず、コメントとして投稿します。`;

/** 記録の 1 行。分からないときは、投稿していないとは言わない */
export function reviewRecordOf(
  card: Pick<ToolCard, "answers">,
  review: GithubReviewCard,
  state: GithubReviewPostState | undefined = review.result,
): { label: string; tone: PublishTone } {
  const approval = card.answers?.find((answer) => answer.index === 0)?.approval;
  if (approval === false) return { label: "投稿をやめました（投稿していません）", tone: "neutral" };
  if (approval === undefined && state === undefined) {
    const reason = review.ended ? POST_ENDED[review.ended] : "回答なしで終了";
    return { label: `${reason}（投稿していません）`, tone: "neutral" };
  }
  switch (state?.status) {
    case "posted":
      return { label: `レビューを投稿しました（指摘 ${review.comments.length} 件）`, tone: "ok" };
    case "not_posted":
      return { label: "レビューを投稿できませんでした（投稿していません）", tone: "danger" };
    case "needs_check":
      return { label: "レビューを投稿できたかを確かめてください", tone: "warn" };
    default:
      return { label: "レビューを投稿しています…（取り消せません）", tone: "neutral" };
  }
}

/** 記録に残る結果が途中のもの。中継へ確かめ直すと進んでいることがある */
export function isUnsettledReview(state: GithubReviewPostState | undefined): boolean {
  return state !== undefined && state.status !== "posted" && state.status !== "not_posted";
}

export function reviewRangeLabel({ side, line, startLine }: GithubReviewCard["comments"][number]): string {
  return `${side === "LEFT" ? "変更前" : "変更後"}の ${startLine === null ? "" : `${startLine}〜`}${line} 行`;
}
