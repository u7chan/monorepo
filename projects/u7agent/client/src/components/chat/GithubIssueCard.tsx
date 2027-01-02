import { Fragment, useMemo } from "react";
import { isPendingAskUserCard } from "../../lib/askUser";
import { cn } from "../../lib/cn";
import { issueActionOf, issuePublicNote, issueRecordOf, issueStateLabel, labelChanges } from "../../lib/githubIssue";
import { isUnsettledReview } from "../../lib/githubReview";
import { lineDiff, type DiffLine } from "../../lib/lineDiff";
import { visibleLine, visibleName } from "../../lib/visibleName";
import type { GithubIssueCard, GithubIssuePostState } from "../../types";
import {
  Fact,
  LongText,
  OutLink,
  PostDestination,
  PostRecord,
  WaitingApproval,
  type GithubCardProps,
} from "./GithubApprovalParts";

/** エージェントが求めた Issue の起票と更新の承認。起票は全文、更新は変わるところだけを前後で出す */
export function GithubIssueApprovalCard({ card, answerable, singleColumn, github }: GithubCardProps) {
  const { githubIssue: issue } = card;
  if (issue === undefined) return null;
  const action = issueActionOf(issue);
  if (!answerable || !isPendingAskUserCard(card)) {
    return (
      <PostRecord<GithubIssuePostState>
        card={card}
        post={issue}
        label={`Issue ${action}の承認の記録`}
        summary="確認した内容"
        recordOf={(state) => issueRecordOf(card, issue, state)}
        isUnsettled={isUnsettledReview}
        load={github?.issueState}
        check={github?.checkIssue}
        outcome={({ url, error }) => (
          <>
            {error ? <p className="text-2xs break-words text-ink-soft">{error}</p> : null}
            {url && !issue.issue ? <OutLink href={url}>起票した Issue を見る</OutLink> : null}
          </>
        )}
      >
        {() => <IssueContent issue={issue} />}
      </PostRecord>
    );
  }
  return (
    <WaitingApproval
      card={card}
      publicationId={issue.publicationId}
      label={`Issue ${action}の承認`}
      destination={<PostDestination post={issue} />}
      publicNote={issuePublicNote(`${action}する`)}
      approveLabel={`${action}する`}
      expiresAt={issue.expiresAt}
      singleColumn={singleColumn}
      {...(github === undefined ? {} : { github })}
    >
      <IssueContent issue={issue} />
    </WaitingApproval>
  );
}

const ADDED = "bg-ok/10 text-ok-text";
const REMOVED = "bg-danger/10 text-danger-text";

function IssueContent({ issue }: { issue: GithubIssueCard }) {
  const { title, body, labels, state, before } = issue;
  return (
    <div className="grid min-w-0 gap-2.5 text-1xs">
      <dl className="grid min-w-0 gap-2">
        {title === null ? null : (
          <Fact label="題名">
            {before ? <Change from={visibleName(before.title)} to={visibleName(title)} /> : visibleName(title)}
          </Fact>
        )}
        {labels === null ? null : (
          <Fact label="ラベル">
            <Labels before={before?.labels ?? labels} after={labels} />
          </Fact>
        )}
        {state === null || before === null ? null : (
          <Fact label="状態">
            <Change from={issueStateLabel(before.state)} to={issueStateLabel(state)} />
          </Fact>
        )}
      </dl>
      {body === null ? null : (
        <div className="grid min-w-0 gap-1.5 rounded-md border border-line/70 px-2.5 py-2">
          <p className="font-medium text-ink">{before ? "本文の変更" : "本文"}</p>
          {before ? (
            <BodyDiff before={before.body} after={body} />
          ) : (
            <div className="min-w-0 text-ink">
              <LongText text={body.trim() === "" ? "（なし）" : body} />
            </div>
          )}
        </div>
      )}
      {before ? <p className="text-2xs text-ink-muted">ここに出ていない項目は変わりません。</p> : null}
    </div>
  );
}

function Change({ from, to }: { from: string; to: string }) {
  return (
    <span className="grid min-w-0 gap-0.5">
      <del className={cn("w-fit max-w-full rounded-sm px-1 break-words no-underline", REMOVED)}>− {from}</del>
      <ins className={cn("w-fit max-w-full rounded-sm px-1 break-words no-underline", ADDED)}>＋ {to}</ins>
    </span>
  );
}

function Labels({ before, after }: { before: readonly string[]; after: readonly string[] }) {
  const { kept, added, removed } = labelChanges(before, after);
  if (kept.length + added.length + removed.length === 0) return <>なし</>;
  const chip = (label: string, mark: string, tone: string) => (
    <li key={`${mark}${label}`} className={cn("max-w-full rounded-sm border px-1.5 text-2xs break-words", tone)}>
      {mark}
      {visibleName(label)}
    </li>
  );
  return (
    <ul className="flex min-w-0 flex-wrap gap-1">
      {removed.map((label) => chip(label, "− ", cn("border-danger/30", REMOVED)))}
      {added.map((label) => chip(label, "＋ ", cn("border-ok/30", ADDED)))}
      {kept.map((label) => chip(label, "", "border-line text-ink-soft"))}
    </ul>
  );
}

const LINE: Record<DiffLine["kind"], { mark: string; tone: string }> = {
  same: { mark: " ", tone: "text-ink-soft" },
  add: { mark: "+", tone: ADDED },
  delete: { mark: "-", tone: REMOVED },
};

function BodyDiff({ before, after }: { before: string; after: string }) {
  const hunks = useMemo(() => lineDiff(before, after), [before, after]);
  return (
    <div className="max-h-80 min-w-0 scrollbar-thin overflow-y-auto rounded-sm border border-line/60 bg-soft py-1 font-mono text-2xs leading-relaxed">
      {hunks.map(({ lines }, index) => (
        <Fragment key={index}>
          {index === 0 ? null : <div className="px-2 text-ink-faint">⋯</div>}
          {lines.map(({ kind, text }, at) => (
            <div key={at} className={cn("px-2 break-all whitespace-pre-wrap", LINE[kind].tone)}>
              {LINE[kind].mark}
              {visibleLine(text)}
            </div>
          ))}
        </Fragment>
      ))}
    </div>
  );
}
