import { isPendingAskUserCard } from "../../lib/askUser";
import { cn } from "../../lib/cn";
import { isUnsettledReview, REVIEW_PUBLIC_NOTE, reviewRangeLabel, reviewRecordOf } from "../../lib/githubReview";
import { visibleLine, visibleName } from "../../lib/visibleName";
import type { GithubReviewCard, GithubReviewPostState } from "../../types";
import {
  LongText,
  OutLink,
  PostDestination,
  PostRecord,
  WaitingApproval,
  type GithubCardProps,
} from "./GithubApprovalParts";

/** エージェントが求めたレビュー投稿の承認。本文と、指摘ごとの該当行と全文を出し、1 回で承認する */
export function GithubReviewApprovalCard({ card, answerable, singleColumn, github }: GithubCardProps) {
  const { githubReview: review } = card;
  if (review === undefined) return null;
  if (!answerable || !isPendingAskUserCard(card)) {
    return (
      <PostRecord<GithubReviewPostState>
        card={card}
        post={review}
        label="レビュー投稿の承認の記録"
        summary={`確認した内容（指摘 ${review.comments.length} 件）`}
        recordOf={(state) => reviewRecordOf(card, review, state)}
        isUnsettled={isUnsettledReview}
        load={github?.reviewState}
        check={github?.checkReview}
        outcome={({ url, error }) => (
          <>
            {error ? <p className="text-2xs break-words text-ink-soft">{error}</p> : null}
            {url ? <OutLink href={url}>投稿したレビューを見る</OutLink> : null}
          </>
        )}
      >
        {() => <ReviewContent review={review} />}
      </PostRecord>
    );
  }
  return (
    <WaitingApproval
      card={card}
      publicationId={review.publicationId}
      label="レビュー投稿の承認"
      destination={<PostDestination post={review} />}
      publicNote={REVIEW_PUBLIC_NOTE}
      approveLabel="投稿する"
      expiresAt={review.expiresAt}
      singleColumn={singleColumn}
      {...(github === undefined ? {} : { github })}
    >
      <ReviewContent review={review} />
    </WaitingApproval>
  );
}

function ReviewContent({ review }: { review: GithubReviewCard }) {
  return (
    <div className="grid min-w-0 gap-2 text-1xs">
      <p className="text-ink-muted">
        対象のコミット <code className="text-2xs">{review.commitOid.slice(0, 7)}</code>（指摘 {review.comments.length}{" "}
        件）
      </p>
      <div className="grid min-w-0 gap-1.5 rounded-md border border-line/70 px-2.5 py-2">
        <p className="font-medium text-ink">レビューの本文</p>
        <div className="min-w-0 text-ink">
          <LongText text={review.body} />
        </div>
      </div>
      <ol className="grid min-w-0 gap-2">
        {review.comments.map((comment, index) => (
          <li key={index} className="grid min-w-0 gap-1.5 rounded-md border border-line/70 px-2.5 py-2">
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-medium text-ink">{index + 1}.</span>
              <code className="min-w-0 text-2xs break-all text-ink">
                <bdi>{visibleName(comment.path)}</bdi>
              </code>
              <span className="text-2xs text-ink-muted">{reviewRangeLabel(comment)}</span>
            </p>
            <div className="max-h-60 min-w-0 scrollbar-thin overflow-y-auto rounded-sm border border-line/60 bg-soft py-1 font-mono text-2xs leading-relaxed">
              {comment.excerpt.split("\n").map((line, at) => (
                <div
                  key={at}
                  className={cn(
                    "px-2 break-all whitespace-pre-wrap",
                    line.startsWith("+")
                      ? "bg-ok/10 text-ok-text"
                      : line.startsWith("-")
                        ? "bg-danger/10 text-danger-text"
                        : "text-ink-soft",
                  )}
                >
                  {visibleLine(line) || " "}
                </div>
              ))}
            </div>
            <div className="min-w-0 text-ink">
              <LongText text={comment.body} />
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
