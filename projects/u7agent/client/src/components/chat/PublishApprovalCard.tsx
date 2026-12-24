import { useState, type ReactNode } from "react";
import type { ToolCard } from "../../lib/chatTypes";
import { isPendingAskUserCard } from "../../lib/askUser";
import { cn } from "../../lib/cn";
import {
  canOpenShareDialog,
  PUBLISH_AGENT_NOTE,
  PUBLISH_CHANGED_NOTE,
  PUBLISH_DIALOG_RUNNING_NOTE,
  PUBLISH_PUBLIC_NOTE,
  PUBLISH_RELEASE_NOTE,
  publishRecordOf,
  publishRecordUrl,
  publishSizeLabel,
  publishTargetNote,
  type PublishTone,
} from "../../lib/publishApproval";
import { dangerousReasonLabel } from "../../lib/sharedContentDangerous";
import { visibleName } from "../../lib/visibleName";
import type { AskUserAnswer, PublishApproval } from "../../types";
import { DisclosureChevronIcon, ExternalLinkIcon, ShareIcon, WarningIcon } from "../icons";

type AnswerResult = { ok: true } | { ok: false; error: string };

export type PublishApprovalCardProps = {
  card: ToolCard;
  /** 実行中の run に属するカードだけ回答できる */
  answerable: boolean;
  singleColumn: boolean;
  onAnswer: (toolCallId: string, answers: AskUserAnswer[]) => Promise<AnswerResult>;
  /** 設定 → 共有 の「公開の除外」へ移る。カードは待機のまま残る */
  onOpenExclusions?: () => void;
  /** 同じ公開元の共有ダイアログを開く。更新のカードは対象の id も渡す。未指定は導線を出さない */
  onOpenShareDialog?: (directory: string, shareId?: string) => void;
  /** 実行中などで共有ダイアログを開けない理由 */
  shareBlocked?: boolean;
};

const TONE: Record<PublishTone, string> = {
  neutral: "text-ink-muted",
  ok: "text-ok-text",
  warn: "text-warn",
  danger: "text-danger-text",
};

/**
 * エージェントからの公開の承認。回答は「公開する / やめる」の真偽だけで、除外の解除は共有ダイアログに任せる。
 * 待機中も回答後も、BFF が計算した同じ中身を出す。
 */
export function PublishApprovalCard({
  card,
  answerable,
  singleColumn,
  onAnswer,
  onOpenExclusions,
  onOpenShareDialog,
  shareBlocked = false,
}: PublishApprovalCardProps) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();
  const { publish } = card;
  if (publish === undefined) return null;
  const waiting = answerable && isPendingAskUserCard(card);

  const answer = async (approval: boolean): Promise<void> => {
    if (sending || sent) return;
    setSending(true);
    setError(undefined);
    const result = await onAnswer(card.id, [{ index: 0, approval }]);
    setSending(false);
    if (result.ok) setSent(true);
    else setError(result.error);
  };

  if (!waiting) {
    return (
      <PublishRecordView
        card={card}
        publish={publish}
        {...(onOpenShareDialog === undefined ? {} : { onOpenShareDialog })}
        shareBlocked={shareBlocked}
      />
    );
  }
  const busy = sending || sent;
  const note = publishTargetNote(publish.target);
  return (
    <section
      aria-label="公開の承認"
      className={cn(
        "grid min-w-0 gap-0 overflow-hidden rounded-xl border bg-panel",
        sent ? "border-line" : "ask-user-waiting",
      )}
    >
      <div
        className={cn("flex items-start gap-2.5 border-b border-line/60", singleColumn ? "px-2.5 py-2" : "px-3 py-2.5")}
      >
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border border-accent/30 bg-accent-wash text-accent-bright">
          <ShareIcon />
        </span>
        <div className="grid min-w-0 flex-1 gap-0.5">
          <p className="text-1sm font-semibold break-words text-ink">{card.questions?.[0]?.question}</p>
          <p className={cn("text-1xs break-words", note.warn ? "text-warn" : "text-ink-soft")}>{note.text}</p>
        </div>
      </div>
      <div className={cn("grid gap-3", singleColumn ? "px-2.5 py-2.5" : "px-3 py-3")}>
        <PublishFacts publish={publish} />
        <PublishExclusions publish={publish} {...(onOpenExclusions === undefined ? {} : { onOpenExclusions })} />
        <AgentNotes agent={publish.agent} />
        <div className="grid gap-1 text-1xs break-words text-ink-muted">
          <p className="text-warn">{PUBLISH_PUBLIC_NOTE}</p>
          <p>{PUBLISH_RELEASE_NOTE}</p>
          <p>{PUBLISH_CHANGED_NOTE}</p>
        </div>
      </div>
      <div
        className={cn(
          "flex flex-wrap items-center justify-end gap-2 border-t border-line/60",
          singleColumn ? "px-2.5 py-2" : "px-3 py-2",
        )}
      >
        <span aria-live="polite" className="min-w-0 flex-1 text-2xs break-words text-ink-faint">
          {error !== undefined ? (
            <span role="alert" className="text-danger-text">
              {error}
            </span>
          ) : busy ? (
            "送信中…"
          ) : null}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void answer(false)}
          className="btn-quiet px-3 singleColumn:min-h-11"
        >
          やめる
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void answer(true)}
          className="btn-primary px-3 singleColumn:min-h-11"
        >
          公開する
        </button>
      </div>
    </section>
  );
}

function PublishRecordView({
  card,
  publish,
  onOpenShareDialog,
  shareBlocked,
}: {
  card: ToolCard;
  publish: PublishApproval;
  onOpenShareDialog?: (directory: string, shareId?: string) => void;
  shareBlocked: boolean;
}) {
  const record = publishRecordOf(card);
  const url = publishRecordUrl(publish);
  return (
    <section
      aria-label="公開の承認の記録"
      className="grid min-w-0 gap-1.5 rounded-lg border border-line/70 bg-panel px-2.5 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-1xs">
        <span className={cn("shrink-0", TONE[record.tone])}>
          <ShareIcon />
        </span>
        <span className={cn("shrink-0 font-medium", TONE[record.tone])}>{record.label}</span>
        <code className="min-w-0 text-2xs break-all text-ink-faint">{visibleName(publish.sourcePath)}</code>
      </div>
      {record.detail === undefined ? null : (
        <p className="text-1xs break-words whitespace-pre-line text-ink-soft">{record.detail}</p>
      )}
      {url === undefined ? null : (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="flex w-fit max-w-full items-center gap-1 text-1xs break-all text-accent-text underline"
        >
          {url}
          <ExternalLinkIcon />
        </a>
      )}
      <Disclosure summary={`確認した内容（${publishSizeLabel(publish)}）`}>
        <PublishFacts publish={publish} />
        <PublishExclusions publish={publish} />
        <AgentNotes agent={publish.agent} />
      </Disclosure>
      {canOpenShareDialog(card) && onOpenShareDialog !== undefined ? (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={shareBlocked}
            onClick={() =>
              onOpenShareDialog(publish.directory, publish.target.kind === "update" ? publish.target.id : undefined)
            }
            className="btn-quiet w-fit px-2.5 singleColumn:min-h-11"
          >
            共有ダイアログを開く
          </button>
          {shareBlocked ? <span className="text-2xs text-ink-faint">{PUBLISH_DIALOG_RUNNING_NOTE}</span> : null}
        </div>
      ) : null}
    </section>
  );
}

function PublishFacts({ publish }: { publish: PublishApproval }) {
  const { target } = publish;
  return (
    <dl className="grid min-w-0 gap-1.5 text-1xs">
      <Fact label="公開元">
        <code className="break-all">{visibleName(publish.sourcePath)}</code>
      </Fact>
      {target.kind === "update" ? (
        <Fact label="更新する共有物">
          {visibleName(target.name)}
          {target.publicUrl === null ? null : (
            <span className="block break-all text-ink-muted">{target.publicUrl}</span>
          )}
        </Fact>
      ) : null}
      <Fact label="公開する内容">{publishSizeLabel(publish)}</Fact>
    </dl>
  );
}

function PublishExclusions({ publish, onOpenExclusions }: { publish: PublishApproval; onOpenExclusions?: () => void }) {
  const { autoExcluded, released } = publish;
  return (
    <div className="grid min-w-0 gap-2.5 text-1xs">
      {released.length === 0 ? null : (
        <div className="grid min-w-0 gap-1 rounded-lg border border-warn/40 px-2.5 py-2">
          <p className="flex min-w-0 gap-1.5 text-warn">
            <span className="shrink-0">
              <WarningIcon />
            </span>
            <span className="min-w-0 break-words">
              以前に除外を解除したため、公開される危険なファイル {released.length} 件
            </span>
          </p>
          <DangerousList files={released} />
        </div>
      )}
      <dl className="grid min-w-0 gap-1.5">
        <Fact label="共通の除外">
          <NameList names={publish.commonExcludeNames} />
          {onOpenExclusions === undefined ? null : (
            <button type="button" onClick={onOpenExclusions} className="mt-0.5 block w-fit text-accent-text underline">
              設定 → 共有「公開の除外」を開く
            </button>
          )}
        </Fact>
        {autoExcluded.files.length === 0 ? null : (
          <Fact label="自動で除く危険なファイル">
            <DangerousList files={autoExcluded.files.slice(0, AUTO_EXCLUDED_SHOWN)} />
            {autoExcluded.files.length <= AUTO_EXCLUDED_SHOWN ? null : (
              <Disclosure
                summary={`ほか ${autoExcluded.files.length - AUTO_EXCLUDED_SHOWN} 件${autoExcluded.truncated ? "以上" : ""}`}
              >
                <DangerousList files={autoExcluded.files.slice(AUTO_EXCLUDED_SHOWN)} />
              </Disclosure>
            )}
          </Fact>
        )}
        {publish.savedExcludeNames.length === 0 ? null : (
          <Fact label="この共有物の除外">
            <NameList names={publish.savedExcludeNames} />
          </Fact>
        )}
        {publish.addedExcludeNames.length === 0 ? null : (
          <Fact label="今回追加する除外">
            <NameList names={publish.addedExcludeNames} />
          </Fact>
        )}
      </dl>
    </div>
  );
}

function AgentNotes({ agent }: { agent: PublishApproval["agent"] }) {
  if (agent.name === null && agent.excludes.length === 0) return null;
  return (
    <div className="grid min-w-0 gap-1 rounded-lg border border-line bg-soft px-2.5 py-2 text-1xs">
      <p className="font-medium text-ink-soft">エージェントの説明</p>
      <p className="break-words text-ink-muted">{PUBLISH_AGENT_NOTE}</p>
      <dl className="grid min-w-0 gap-1.5">
        {agent.name === null ? null : <Fact label="表示名">{agent.name}</Fact>}
        {agent.excludes.length === 0 ? null : (
          <Fact label="除外の理由">
            <ul className="grid gap-0.5">
              {agent.excludes.map(({ name, reason }, index) => (
                <li key={`${index}:${name}`} className="break-words">
                  <NameTag name={name} />
                  {reason === "" ? null : `: ${reason}`}
                </li>
              ))}
            </ul>
          </Fact>
        )}
      </dl>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-4 gap-x-2 gap-y-0.5 singleColumn:grid-cols-1">
      <dt className="break-words text-ink-faint">{label}</dt>
      <dd className="col-span-3 min-w-0 break-words text-ink singleColumn:col-span-1">{children}</dd>
    </div>
  );
}

/** 公開しないファイルなので畳む (公開される `released` は全件を出す) */
const AUTO_EXCLUDED_SHOWN = 5;

/** 既定だけで十数件になるため、長い一覧は畳む */
const NAMES_SHOWN = 6;

/** 名前はカンマや空白を含められるため、つなげて並べない (1 件の名前と複数の名前が同じ見た目になる) */
function NameList({ names }: { names: readonly string[] }) {
  if (names.length === 0) return <span className="text-ink-muted">なし</span>;
  return (
    <div className="grid min-w-0 gap-1">
      <NameTags names={names.slice(0, NAMES_SHOWN)} />
      {names.length <= NAMES_SHOWN ? null : (
        <Disclosure summary={`ほか ${names.length - NAMES_SHOWN} 件`}>
          <NameTags names={names.slice(NAMES_SHOWN)} />
        </Disclosure>
      )}
    </div>
  );
}

function NameTags({ names }: { names: readonly string[] }) {
  return (
    <ul className="flex min-w-0 flex-wrap gap-1">
      {names.map((name) => (
        <li key={name} className="flex min-w-0">
          <NameTag name={name} />
        </li>
      ))}
    </ul>
  );
}

/** 1 つの名前の範囲を枠で示す。右から左の文字が隣の表示を巻き込まないよう bdi で閉じる */
function NameTag({ name }: { name: string }) {
  return (
    <code className="min-w-0 rounded-sm border border-line bg-soft px-1 break-all text-ink-soft">
      <bdi>{visibleName(name)}</bdi>
    </code>
  );
}

function DangerousList({ files }: { files: PublishApproval["released"] }) {
  return (
    <ul className="grid min-w-0 gap-0.5">
      {files.map((file) => (
        <li key={file.path} className="min-w-0 text-ink-muted">
          <NameTag name={file.path} />（{dangerousReasonLabel(file.reason)}）
        </li>
      ))}
    </ul>
  );
}

function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="min-w-0 text-1xs text-ink-muted">
      <summary className="disclosure-summary flex w-fit max-w-full cursor-pointer items-center gap-1 rounded-md transition-colors outline-none hover:text-ink focus-visible:ring-1 focus-visible:ring-focus singleColumn:min-h-11">
        <DisclosureChevronIcon />
        <span className="min-w-0 break-words">{summary}</span>
      </summary>
      <div className="grid min-w-0 gap-2.5 pt-1.5">{children}</div>
    </details>
  );
}
