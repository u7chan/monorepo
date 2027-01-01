import { useEffect, useRef, useState } from "react";
import { isPendingAskUserCard } from "../../lib/askUser";
import type { ToolCard } from "../../lib/chatTypes";
import { cn } from "../../lib/cn";
import { messageFor } from "../../lib/errors";
import { COMMENT_PUBLIC_NOTE, commentItemOf, commentRecordOf, isUnsettledComments } from "../../lib/githubComment";
import { createPublicationUpdates } from "../../lib/githubPullRequest";
import { visibleName } from "../../lib/visibleName";
import type { GithubCommentCard, GithubCommentPostState } from "../../types";
import { GitHubIcon } from "../icons";
import {
  Disclosure,
  LongText,
  OutLink,
  TONE,
  WaitingApproval,
  type GithubCardActions,
  type GithubCardProps,
} from "./GithubApprovalParts";

/** エージェントが求めたコメント投稿の承認。中継が固定した宛先と全文を出し、まとめて 1 回で承認する */
export function GithubCommentApprovalCard({ card, answerable, singleColumn, github }: GithubCardProps) {
  const { githubComment: comment } = card;
  if (comment === undefined) return null;
  const actions = github === undefined ? {} : { github };
  if (!answerable || !isPendingAskUserCard(card)) return <CommentRecord card={card} comment={comment} {...actions} />;
  return (
    <WaitingApproval
      card={card}
      publicationId={comment.publicationId}
      label="コメント投稿の承認"
      destination={<Destination comment={comment} />}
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

function CommentRecord({
  card,
  comment,
  github,
}: {
  card: ToolCard;
  comment: GithubCommentCard;
  github?: GithubCardActions;
}) {
  const [latest, setLatest] = useState<GithubCommentPostState>();
  const [updates] = useState(() => createPublicationUpdates<GithubCommentPostState>(setLatest));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const running = card.phase === "running";
  const state = running ? comment.result : (latest ?? comment.result);
  const record = commentRecordOf(card, comment, state);
  const { publicationId } = comment;

  // 会話に残るのはツールが終わった時点の状態。停止の後に進んだ分は、表示したときに 1 回だけ確かめる
  const refreshed = useRef(false);
  const stale = !running && github !== undefined && isUnsettledComments(comment.result);
  useEffect(() => {
    if (!stale || refreshed.current) return;
    refreshed.current = true;
    void updates.refresh(() => github.commentState(publicationId));
  }, [github, publicationId, stale, updates]);

  const check = async (): Promise<void> => {
    if (busy || github === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      await updates.run(() => github.checkComments(publicationId));
    } catch (reason) {
      setError(messageFor(reason));
    }
    setBusy(false);
  };

  return (
    <section
      aria-label="コメント投稿の承認の記録"
      className="grid min-w-0 gap-1.5 rounded-lg border border-line/70 bg-panel px-2.5 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-1xs" aria-live="polite">
        <span className={cn("shrink-0", TONE[record.tone])}>
          <GitHubIcon />
        </span>
        <span className={cn("min-w-0 font-medium break-words", TONE[record.tone])}>{record.label}</span>
        <code className="min-w-0 text-2xs break-all text-ink-faint">
          {visibleName(comment.repository)} #{comment.pullRequest.number}
        </code>
      </div>
      <OutLink href={comment.pullRequest.url}>{comment.pullRequest.url}</OutLink>
      {!running && github !== undefined && isUnsettledComments(state) ? (
        <div className="grid min-w-0 gap-2 border-t border-line/60 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void check()}
              className="btn-quiet px-2.5 singleColumn:min-h-11"
            >
              状態を確かめる
            </button>
            {busy ? <span className="text-2xs text-ink-faint">GitHub に確かめています…</span> : null}
          </div>
          {error === undefined ? null : (
            <p role="alert" className="text-2xs break-words text-danger-text">
              {error}
            </p>
          )}
        </div>
      ) : null}
      <Disclosure summary={`確認した内容（${comment.comments.length} 件）`}>
        <CommentList comment={comment} {...(state === undefined ? {} : { state })} />
      </Disclosure>
    </section>
  );
}

function Destination({ comment }: { comment: GithubCommentCard }) {
  return (
    <div className="grid min-w-0 gap-1">
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 text-sm font-semibold break-all text-ink-strong">
          {visibleName(comment.repository)}
        </span>
        <span className="text-1xs text-ink-muted">の</span>
        <code className="min-w-0 rounded-sm border border-line bg-soft px-1.5 text-1sm font-semibold break-all text-ink">
          PR #{comment.pullRequest.number}
        </code>
        <span className="text-1xs text-ink-muted">へ</span>
      </p>
      <p className="min-w-0 text-1xs break-words text-ink-muted">{visibleName(comment.pullRequest.title)}</p>
    </div>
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
                {index + 1}. {replyTo ? "指摘への返信" : "PR 全体へのコメント"}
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
