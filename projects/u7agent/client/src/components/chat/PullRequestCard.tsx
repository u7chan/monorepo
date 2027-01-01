import { useEffect, useRef, useState } from "react";
import type { ToolCard } from "../../lib/chatTypes";
import { isPendingAskUserCard } from "../../lib/askUser";
import { cn } from "../../lib/cn";
import { messageFor } from "../../lib/errors";
import { isCompletePin } from "../../lib/githubSettings";
import {
  createPublicationUpdates,
  diffLineKinds,
  fileChangeLabel,
  isUnsettledPublication,
  PULL_REQUEST_PUBLIC_NOTE,
  PULL_REQUEST_UNCOMMITTED_NOTE,
  PUSH_DIFF_NOTE,
  PUSH_PUBLIC_NOTE,
  pullRequestBaseNote,
  pullRequestBranchUrl,
  pullRequestRecordOf,
  splitDiff,
  type DiffLineKind,
  type DiffSection,
} from "../../lib/githubPullRequest";
import { visibleLine, visibleName } from "../../lib/visibleName";
import type { GithubPublicationState, GithubPullRequestCard } from "../../types";
import { DisclosureChevronIcon, GitHubIcon } from "../icons";
import { PinInput } from "../PinInput";
import {
  Disclosure,
  Fact,
  LongText,
  OutLink,
  APPROVAL_PIN_LABEL,
  TONE,
  WaitingApproval,
  Warning,
  type GithubCardActions,
  type GithubCardProps,
} from "./GithubApprovalParts";

/** エージェントが求めた PR 作成の承認。中継が固定した内容だけを出し、承認には PIN を求める */
export function PullRequestApprovalCard({ card, answerable, singleColumn, github }: GithubCardProps) {
  const { pullRequest } = card;
  if (pullRequest === undefined) return null;
  return answerable && isPendingAskUserCard(card) ? (
    <Waiting
      card={card}
      pullRequest={pullRequest}
      singleColumn={singleColumn}
      {...(github === undefined ? {} : { github })}
    />
  ) : (
    <PullRequestRecordView card={card} pullRequest={pullRequest} {...(github === undefined ? {} : { github })} />
  );
}

function Waiting({
  card,
  pullRequest,
  singleColumn,
  github,
}: Omit<GithubCardProps, "answerable"> & { pullRequest: GithubPullRequestCard }) {
  return (
    <WaitingApproval
      card={card}
      publicationId={pullRequest.publicationId}
      label={pullRequest.target ? "PR への追加の承認" : "PR 作成の承認"}
      destination={<Destination pullRequest={pullRequest} />}
      publicNote={pullRequest.target ? PUSH_PUBLIC_NOTE : PULL_REQUEST_PUBLIC_NOTE}
      approveLabel={pullRequest.target ? "PR に追加" : "PR を作る"}
      expiresAt={pullRequest.expiresAt}
      singleColumn={singleColumn}
      {...(github === undefined ? {} : { github })}
    >
      {pullRequest.uncommittedChanges ? <Warning>{PULL_REQUEST_UNCOMMITTED_NOTE}</Warning> : null}
      <Facts pullRequest={pullRequest} />
      <ChangedFiles
        pullRequest={pullRequest}
        {...(github === undefined ? {} : { loadDiff: () => github.loadDiff(card.id, pullRequest.publicationId) })}
      />
    </WaitingApproval>
  );
}

function PullRequestRecordView({
  card,
  pullRequest,
  github,
}: {
  card: ToolCard;
  pullRequest: GithubPullRequestCard;
  github?: GithubCardActions;
}) {
  const [latest, setLatest] = useState<GithubPublicationState>();
  const [updates] = useState(() => createPublicationUpdates(setLatest));
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const running = card.phase === "running";
  const state = running ? pullRequest.result : (latest ?? pullRequest.result);
  const record = pullRequestRecordOf(card, pullRequest, state);
  const { publicationId } = pullRequest;
  // 分岐で複製されたカードからは、サーバーもやり直しを受け付けない
  const retryable = state?.retryable === true && pullRequest.sessionId === github?.sessionId;

  // 会話に残るのはツールが終わった時点の状態。停止の後に進んだ分は、表示したときに 1 回だけ確かめる
  const refreshed = useRef(false);
  const stale = !running && github !== undefined && isUnsettledPublication(pullRequest.result);
  useEffect(() => {
    if (!stale || refreshed.current) return;
    refreshed.current = true;
    void updates.refresh(() => github.state(publicationId));
  }, [github, publicationId, stale, updates]);

  const run = async (action: () => Promise<GithubPublicationState>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await updates.run(action);
    } catch (reason) {
      setError(messageFor(reason));
    }
    setPin("");
    setBusy(false);
  };

  return (
    <section
      aria-label={pullRequest.target ? "PR への追加の承認の記録" : "PR 作成の承認の記録"}
      className="grid min-w-0 gap-1.5 rounded-lg border border-line/70 bg-panel px-2.5 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-1xs" aria-live="polite">
        <span className={cn("shrink-0", TONE[record.tone])}>
          <GitHubIcon />
        </span>
        <span className={cn("min-w-0 font-medium break-words", TONE[record.tone])}>{record.label}</span>
        <code className="min-w-0 text-2xs break-all text-ink-faint">
          {visibleName(pullRequest.repository)}
          {pullRequest.target ? ` #${pullRequest.target.number}` : null} ← {visibleName(pullRequest.branch)}
        </code>
      </div>
      {record.detail === undefined ? null : (
        <p className="text-1xs break-words whitespace-pre-line text-ink-soft">{record.detail}</p>
      )}
      {state?.pullRequest ? (
        <OutLink href={state.pullRequest.url}>{state.pullRequest.url}</OutLink>
      ) : state?.published || state?.stage === "needs_check" ? (
        <OutLink href={pullRequestBranchUrl(pullRequest)}>GitHub でブランチを見る</OutLink>
      ) : null}
      {!running && github !== undefined && isUnsettledPublication(state) ? (
        <form
          className="grid min-w-0 gap-2 border-t border-line/60 pt-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (isCompletePin(pin)) void run(() => github.retry(publicationId, pin));
          }}
        >
          {retryable ? <PinInput label={APPROVAL_PIN_LABEL} value={pin} disabled={busy} onChange={setPin} /> : null}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => github.check(publicationId))}
              className="btn-quiet px-2.5 singleColumn:min-h-11"
            >
              状態を確かめる
            </button>
            {retryable ? (
              <button
                type="submit"
                disabled={busy || !isCompletePin(pin)}
                className="btn-primary px-2.5 singleColumn:min-h-11"
              >
                PR の作成を続ける
              </button>
            ) : null}
            {busy ? <span className="text-2xs text-ink-faint">GitHub に確かめています…</span> : null}
          </div>
          {error === undefined ? null : (
            <p role="alert" className="text-2xs break-words text-danger-text">
              {error}
            </p>
          )}
        </form>
      ) : null}
      <Disclosure summary={`確認した内容（${pullRequest.files.length} ファイル）`}>
        <Destination pullRequest={pullRequest} />
        <Facts pullRequest={pullRequest} />
        <ChangedFiles pullRequest={pullRequest} />
      </Disclosure>
    </section>
  );
}

/** 宛先。ほかのどの項目よりも先に、大きく出す */
function Destination({ pullRequest }: { pullRequest: GithubPullRequestCard }) {
  const { target } = pullRequest;
  const note = target ? undefined : pullRequestBaseNote(pullRequest);
  return (
    <div className="grid min-w-0 gap-1">
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 text-sm font-semibold break-all text-ink-strong">
          {visibleName(pullRequest.repository)}
        </span>
        <span className="text-1xs text-ink-muted">の</span>
        <code
          className={cn(
            "min-w-0 rounded-sm border px-1.5 text-1sm font-semibold break-all",
            note === undefined ? "border-line bg-soft text-ink" : "border-warn/50 bg-soft text-warn",
          )}
        >
          {target ? `PR #${target.number}` : <bdi>{visibleName(pullRequest.base)}</bdi>}
        </code>
        <span className="text-1xs text-ink-muted">へ</span>
      </p>
      {note === undefined ? null : <Warning>{note}</Warning>}
    </div>
  );
}

function Facts({ pullRequest }: { pullRequest: GithubPullRequestCard }) {
  const { commit } = pullRequest;
  const [author, committer] = [commit.author, commit.committer].map(
    ({ name, email }) => `${visibleName(name)} <${visibleName(email)}>`,
  );
  return (
    <dl className="grid min-w-0 gap-2 text-1xs">
      <Fact label="PR の題名">
        <span className="font-medium">{visibleName(pullRequest.title)}</span>
      </Fact>
      {pullRequest.target ? null : (
        <Fact label="PR の本文">
          {pullRequest.body === "" ? (
            <span className="text-ink-muted">なし</span>
          ) : (
            <LongText text={pullRequest.body} />
          )}
        </Fact>
      )}
      <Fact label={pullRequest.target ? "ブランチ" : "作るブランチ"}>
        <code className="break-all">{visibleName(pullRequest.branch)}</code>
      </Fact>
      <Fact label="コミット">
        <LongText text={commit.message.trimEnd()} />
      </Fact>
      {author === committer ? (
        <Fact label="公開される名義">
          <span className="break-all">{author}</span>
        </Fact>
      ) : (
        <>
          <Fact label="作者 (author)">
            <span className="break-all">{author}</span>
          </Fact>
          <Fact label="コミッター">
            <span className="break-all">{committer}</span>
          </Fact>
        </>
      )}
    </dl>
  );
}

type DiffState =
  | { phase: "idle" | "loading" }
  | { phase: "error"; error: string }
  | { phase: "ready"; sections: DiffSection[] };

/** 変更ファイル。差分は大きいので、最初に開いたときに取得する */
function ChangedFiles({
  pullRequest,
  loadDiff,
}: {
  pullRequest: GithubPullRequestCard;
  loadDiff?: () => Promise<string>;
}) {
  const { files } = pullRequest;
  const [diff, setDiff] = useState<DiffState>({ phase: "idle" });
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const additions = files.reduce((total, file) => total + file.additions, 0);
  const deletions = files.reduce((total, file) => total + file.deletions, 0);

  const load = () => {
    if (loadDiff === undefined || diff.phase === "loading" || diff.phase === "ready") return;
    setDiff({ phase: "loading" });
    loadDiff().then(
      (text) => setDiff({ phase: "ready", sections: splitDiff(text) }),
      (reason: unknown) => setDiff({ phase: "error", error: messageFor(reason) }),
    );
  };
  const toggle = (index: number, open: boolean) => {
    if (open) load();
    setOpened((current) => {
      const next = new Set(current);
      if (open) next.add(index);
      else next.delete(index);
      return next;
    });
  };
  const allOpen = opened.size === files.length;
  // 一覧と差分は同じ順で作られる。数が合わなければ対応を推測せず、差分をそのまま並べる
  const matched = diff.phase !== "ready" || diff.sections.length === files.length;

  return (
    <div className="grid min-w-0 gap-1.5 text-1xs">
      {pullRequest.target ? <p className="text-ink-muted">{PUSH_DIFF_NOTE}</p> : null}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p className="text-ink-faint">
          変更ファイル {files.length} 件 <Counts additions={additions} deletions={deletions} />
        </p>
        {loadDiff === undefined ? null : (
          <button
            type="button"
            className="btn-quiet px-2 text-2xs singleColumn:min-h-11"
            onClick={() => {
              if (!allOpen) load();
              setOpened(allOpen ? new Set() : new Set(files.keys()));
            }}
          >
            {allOpen ? "差分を閉じる" : "全差分を見る"}
          </button>
        )}
      </div>
      <ul className="grid min-w-0 gap-1">
        {files.map((file, index) => {
          const row = (
            <>
              <code className="min-w-0 flex-1 break-all text-ink">
                <bdi>{visibleName(file.path)}</bdi>
              </code>
              <span className="shrink-0 text-2xs text-ink-muted">{fileChangeLabel(file)}</span>
              <Counts additions={file.additions} deletions={file.deletions} />
            </>
          );
          return (
            <li key={file.path} className="min-w-0 rounded-md border border-line/70">
              {loadDiff === undefined ? (
                <div className="flex min-w-0 items-center gap-2 px-2 py-1">{row}</div>
              ) : (
                <details open={opened.has(index)} onToggle={(event) => toggle(index, event.currentTarget.open)}>
                  <summary className="disclosure-summary flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 transition-colors outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-focus singleColumn:min-h-11">
                    <DisclosureChevronIcon />
                    {row}
                  </summary>
                  {!opened.has(index) ? null : diff.phase === "ready" ? (
                    matched ? (
                      <DiffLines lines={diff.sections[index]!.lines} />
                    ) : (
                      <p className="px-2 py-1 text-ink-muted">差分は一覧の下にまとめて表示しています</p>
                    )
                  ) : (
                    <p className="px-2 py-1 text-ink-muted" role="status">
                      {diff.phase === "error" ? diff.error : "差分を読み込んでいます…"}
                    </p>
                  )}
                </details>
              )}
            </li>
          );
        })}
      </ul>
      {diff.phase === "ready" && !matched ? <DiffLines lines={diff.sections.flatMap(({ lines }) => lines)} /> : null}
    </div>
  );
}

const DIFF_TONE: Record<DiffLineKind, string> = {
  added: "bg-ok/10 text-ok-text",
  deleted: "bg-danger/10 text-danger-text",
  hunk: "text-accent-text",
  meta: "text-ink-faint",
  context: "text-ink-soft",
};
/** 画面の外にある行の描画を省く単位 */
const DIFF_CHUNK = 200;

/** 色だけに頼らないよう、行頭の記号も残す。狭い幅でも横へ送らずに読めるよう折り返す */
function DiffLines({ lines }: { lines: readonly string[] }) {
  const kinds = diffLineKinds(lines);
  const chunks = Array.from({ length: Math.ceil(lines.length / DIFF_CHUNK) }, (_, index) => index * DIFF_CHUNK);
  return (
    <div className="max-h-120 min-w-0 scrollbar-thin overflow-y-auto border-t border-line/60 py-1 font-mono text-2xs leading-relaxed">
      {chunks.map((start) => (
        <div key={start} className="diff-chunk">
          {lines.slice(start, start + DIFF_CHUNK).map((line, offset) => (
            <div
              key={start + offset}
              className={cn("px-2 break-all whitespace-pre-wrap", DIFF_TONE[kinds[start + offset]!])}
            >
              {visibleLine(line) || " "}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function Counts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="shrink-0 text-2xs whitespace-nowrap tabular-nums">
      <span className="text-ok-text">+{additions}</span> <span className="text-danger-text">−{deletions}</span>
    </span>
  );
}
