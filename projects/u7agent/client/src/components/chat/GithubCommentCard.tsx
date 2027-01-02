import { isPendingAskUserCard } from "../../lib/askUser";
import { cn } from "../../lib/cn";
import { COMMENT_PUBLIC_NOTE, commentItemOf, commentRecordOf, isUnsettledComments } from "../../lib/githubComment";
import { visibleName } from "../../lib/visibleName";
import type { GithubCommentCard, GithubCommentPostState } from "../../types";
import {
  LongText,
  OutLink,
  PostDestination,
  PostRecord,
  TONE,
  WaitingApproval,
  type GithubCardProps,
} from "./GithubApprovalParts";

/** エージェントが求めたコメント投稿の承認。中継が固定した宛先と全文を出し、まとめて 1 回で承認する */
export function GithubCommentApprovalCard({ card, answerable, singleColumn, github }: GithubCardProps) {
  const { githubComment: comment } = card;
  if (comment === undefined) return null;
  const actions = github === undefined ? {} : { github };
  if (!answerable || !isPendingAskUserCard(card)) {
    return (
      <PostRecord<GithubCommentPostState>
        card={card}
        post={comment}
        label="コメント投稿の承認の記録"
        summary={`確認した内容（${comment.comments.length} 件）`}
        recordOf={(state) => commentRecordOf(card, comment, state)}
        isUnsettled={isUnsettledComments}
        load={github?.commentState}
        check={github?.checkComments}
      >
        {(state) => <CommentList comment={comment} {...(state === undefined ? {} : { state })} />}
      </PostRecord>
    );
  }
  return (
    <WaitingApproval
      card={card}
      publicationId={comment.publicationId}
      label="コメント投稿の承認"
      destination={<PostDestination post={comment} />}
      publicNote={COMMENT_PUBLIC_NOTE}
      approveLabel={comment.comments.length > 1 ? `${comment.comments.length} 件を投稿する` : "投稿する"}
      expiresAt={comment.expiresAt}
      singleColumn={singleColumn}
      {...actions}
    >
      <CommentList comment={comment} />
    </WaitingApproval>
  );
}

/** 投稿する全文。返信には、元の指摘の抜粋を並べて食い違いに気づけるようにする */
function CommentList({ comment, state }: { comment: GithubCommentCard; state?: GithubCommentPostState }) {
  return (
    <ol className="grid min-w-0 gap-2 text-1xs">
      {comment.comments.map(({ body, replyTo }, index) => {
        const item = state?.items[index];
        const status = item && commentItemOf(item);
        return (
          <li key={index} className="grid min-w-0 gap-1.5 rounded-md border border-line/70 px-2.5 py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium text-ink">
                {index + 1}.{" "}
                {replyTo ? "指摘への返信" : comment.pullRequest.issue ? "Issue へのコメント" : "PR 全体へのコメント"}
              </span>
              {status ? <span className={cn("text-2xs", TONE[status.tone])}>{status.label}</span> : null}
            </div>
            {replyTo ? (
              <div className="grid min-w-0 gap-1 border-l-2 border-line pl-2 text-ink-muted">
                <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs">
                  <span className="break-all">@{visibleName(replyTo.author)}</span>
                  <code className="min-w-0 break-all">
                    <bdi>{visibleName(replyTo.path)}</bdi>
                    {replyTo.line === null ? null : `:${replyTo.line}`}
                  </code>
                  <OutLink href={replyTo.url}>元の指摘</OutLink>
                </p>
                <LongText text={replyTo.excerpt} />
              </div>
            ) : null}
            <div className="min-w-0 text-ink">
              <LongText text={body} />
            </div>
            {item?.error ? <p className="text-2xs break-words text-ink-soft">{item.error}</p> : null}
            {item?.url ? <OutLink href={item.url}>投稿したコメントを見る</OutLink> : null}
          </li>
        );
      })}
    </ol>
  );
}
