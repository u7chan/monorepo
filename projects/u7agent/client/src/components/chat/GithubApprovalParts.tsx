/** GitHub へ書き込む承認カードの共通部分。PR の作成とコメントの投稿で使う */
import { useState, type ReactNode } from "react";
import type { ToolCard } from "../../lib/chatTypes";
import { cn } from "../../lib/cn";
import { messageFor } from "../../lib/errors";
import type { PublishTone } from "../../lib/publishApproval";
import { visibleText } from "../../lib/visibleName";
import type { GithubCommentPostState, GithubPublicationState } from "../../types";
import { DisclosureChevronIcon, ExternalLinkIcon, GitHubIcon, WarningIcon } from "../icons";

/** 開いている会話に束縛した GitHub の操作。失敗は例外で返す */
export type GithubCardActions = {
  sessionId: string;
  loadDiff: (toolCallId: string, publicationId: string) => Promise<string>;
  approve: (toolCallId: string, publicationId: string, pin: string) => Promise<unknown>;
  decline: (toolCallId: string, publicationId: string) => Promise<unknown>;
  state: (publicationId: string) => Promise<GithubPublicationState>;
  check: (publicationId: string) => Promise<GithubPublicationState>;
  commentState: (publicationId: string) => Promise<GithubCommentPostState>;
  checkComments: (publicationId: string) => Promise<GithubCommentPostState>;
  retry: (publicationId: string, pin: string) => Promise<GithubPublicationState>;
};

export type GithubCardProps = {
  card: ToolCard;
  /** 実行中の run に属するカードだけ回答できる */
  answerable: boolean;
  singleColumn: boolean;
  github?: GithubCardActions;
};

export const TONE: Record<PublishTone, string> = {
  neutral: "text-ink-muted",
  ok: "text-ok-text",
  warn: "text-warn",
  danger: "text-danger-text",
};

/** 回答待ちのカード。宛先と内容の下に、PIN の入力と「やめる」を置く */
export function WaitingApproval({
  card,
  publicationId,
  label,
  destination,
  publicNote,
  approveLabel,
  expiresAt,
  singleColumn,
  github,
  children,
}: Omit<GithubCardProps, "answerable"> & {
  publicationId: string;
  label: string;
  destination: ReactNode;
  publicNote: string;
  approveLabel: string;
  expiresAt: number;
  children: ReactNode;
}) {
  const [pin, setPin] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();
  const busy = sending || sent;
  const padding = singleColumn ? "px-2.5 py-2.5" : "px-3 py-3";

  const send = async (run: () => Promise<unknown>): Promise<void> => {
    if (busy) return;
    setSending(true);
    setError(undefined);
    try {
      await run();
      setSent(true);
    } catch (reason) {
      setError(messageFor(reason));
    }
    setPin("");
    setSending(false);
  };
  const decline = () => {
    if (github !== undefined) void send(() => github.decline(card.id, publicationId));
  };

  return (
    <section
      aria-label={label}
      className={cn(
        "grid min-w-0 gap-0 overflow-hidden rounded-xl border bg-panel",
        sent ? "border-line" : "ask-user-waiting",
      )}
    >
      <div
        className={cn("flex items-start gap-2.5 border-b border-line/60", singleColumn ? "px-2.5 py-2" : "px-3 py-2.5")}
      >
        <CardMark />
        <div className="grid min-w-0 flex-1 gap-1">
          <p className="text-1xs break-words text-ink-soft">{card.questions?.[0]?.question}</p>
          {destination}
        </div>
      </div>
      <div className={cn("grid min-w-0 gap-3", padding)}>{children}</div>
      <form
        className={cn("grid min-w-0 gap-2.5 border-t border-line/60", padding)}
        onSubmit={(event) => {
          event.preventDefault();
          if (github !== undefined && pin !== "") void send(() => github.approve(card.id, publicationId, pin));
        }}
      >
        <p className="text-1xs break-words text-warn">{publicNote}</p>
        <PinInput value={pin} disabled={busy} onChange={setPin} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span aria-live="polite" className="min-w-0 flex-1 text-2xs break-words text-ink-faint">
            {error !== undefined ? (
              <span role="alert" className="text-danger-text">
                {error}
              </span>
            ) : busy ? (
              "送信中…"
            ) : (
              `${timeLabel(expiresAt)} まで有効`
            )}
          </span>
          <button
            type="button"
            disabled={busy || github === undefined}
            onClick={decline}
            className="btn-quiet px-3 singleColumn:min-h-11"
          >
            やめる
          </button>
          <button
            type="submit"
            disabled={busy || pin === "" || github === undefined}
            className="btn-primary px-3 singleColumn:min-h-11"
          >
            {approveLabel}
          </button>
        </div>
      </form>
    </section>
  );
}

function CardMark() {
  return (
    <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border border-accent/30 bg-accent-wash text-accent-bright">
      <GitHubIcon />
    </span>
  );
}

/** Markdown は表示しない。リンクや隠れた記法も、公開される文字のまま見せる */
export function LongText({ text }: { text: string }) {
  return <p className="max-h-60 scrollbar-thin overflow-y-auto break-words whitespace-pre-wrap">{visibleText(text)}</p>;
}

export function PinInput({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (pin: string) => void;
}) {
  return (
    <label className="grid min-w-0 gap-1">
      <span className="text-2xs text-ink-faint">承認用の PIN（会話には残りません）</span>
      <input
        className="field text-xs singleColumn:min-h-11"
        type="password"
        value={value}
        disabled={disabled}
        autoComplete="off"
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </label>
  );
}

export function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="flex min-w-0 gap-1.5 text-1xs text-warn">
      <span className="mt-0.5 shrink-0">
        <WarningIcon />
      </span>
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

export function OutLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="flex w-fit max-w-full items-center gap-1 text-1xs break-all text-accent-text underline"
    >
      {children}
      <ExternalLinkIcon />
    </a>
  );
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-4 gap-x-2 gap-y-0.5 singleColumn:grid-cols-1">
      <dt className="break-words text-ink-faint">{label}</dt>
      <dd className="col-span-3 min-w-0 break-words text-ink singleColumn:col-span-1">{children}</dd>
    </div>
  );
}

export function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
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

function timeLabel(at: number): string {
  return new Date(at).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
}
