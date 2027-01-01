import { useCallback, useEffect, useId, useState } from "react";
import { getGithubRepositories } from "../../api/github";
import { usePopoverShell, type PopoverPlaceInput } from "../../hooks/usePopoverShell";
import { cn } from "../../lib/cn";
import { useMessageCopy } from "../../hooks/useMessageCopy";
import { messageFor } from "../../lib/errors";
import type { GithubPublishBlocked, GithubPublishRecovery } from "../../lib/composerSettings";
import {
  GITHUB_PUBLISH_BLOCKED_NOTES,
  GITHUB_PUBLISH_LABEL,
  GITHUB_PUBLISH_NOTE,
  GITHUB_PUBLISH_NO_RECOVERY_NOTE,
  GITHUB_PUBLISH_RECOVERIES,
} from "../../lib/githubPullRequest";
import {
  POPOVER_MARGIN,
  popoverAvailableHeight,
  popoverLeft,
  popoverOpensAbove,
  popoverTop,
  popoverWidth,
} from "../../lib/popoverPlacement";
import type { GithubRepositoriesResponse } from "../../types";
import { ToggleSwitch } from "../ToggleSwitch";
import { CheckIcon, CopyIcon, GitHubIcon, RunSpinnerIcon } from "../icons";

const PICKER_WIDTH = 300;

/** 会話ごとの「GitHub 連携」。切り替えられるのは画面の利用者だけで、既定はオフ。使えないときは理由を出す */
export function GithubPublishPicker({
  value,
  changing,
  onChange,
  blocked,
  recovery,
  recoveryDisabledReason,
  onRecover,
  onShowTools,
  onEditAgent,
}: {
  value: boolean;
  /** 切替の通信中。二度押しを無視する */
  changing: boolean;
  onChange: (value: boolean) => void;
  /** ツールが外れている理由。渡すと切替を出さず、理由と直し方を出す */
  blocked?: GithubPublishBlocked;
  /** この会話のまま使えるようにする操作。無ければ新しい会話を案内する */
  recovery?: GithubPublishRecovery;
  recoveryDisabledReason?: string;
  onRecover: (recovery: GithubPublishRecovery) => void;
  onShowTools: () => void;
  onEditAgent?: () => void;
}) {
  const pickerId = useId();

  const size = useCallback(({ popover, trigger, viewport }: PopoverPlaceInput) => {
    if (trigger === null) return;
    const anchor = trigger.getBoundingClientRect();
    const above = popoverOpensAbove(anchor, viewport.height);
    popover.style.width = `${popoverWidth(PICKER_WIDTH, viewport.width)}px`;
    popover.style.maxHeight = `${popoverAvailableHeight(anchor, viewport.height, above)}px`;
  }, []);

  const place = useCallback(({ popover, trigger, viewport }: PopoverPlaceInput) => {
    if (trigger === null) return null;
    const anchor = trigger.getBoundingClientRect();
    const above = popoverOpensAbove(anchor, viewport.height);
    return {
      left: popoverLeft(anchor, popoverWidth(PICKER_WIDTH, viewport.width), viewport.width),
      top: popoverTop(anchor, popover.getBoundingClientRect().height, above, viewport.height),
    };
  }, []);

  const { triggerProps, popoverProps, containerProps, isOpen, closeBySelection } = usePopoverShell(
    place,
    POPOVER_MARGIN,
    {
      reposition: ({ place: placeNow }) => placeNow(),
      exitOnBlur: ({ close: closeNow }) => closeNow(),
      size,
      openFocus: () => null,
    },
  );
  const { ref: triggerRef } = triggerProps;
  // 一覧の読み込みと切替で高さが変わる。上へ開いた面が入力欄を覆わないよう、置き直す
  useEffect(() => {
    const popover = document.getElementById(pickerId);
    if (!isOpen || popover === null) return;
    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = document.documentElement;
      const next = place({ popover, trigger: triggerRef.current, viewport: { width, height } });
      if (next === null) return;
      popover.style.left = `${next.left}px`;
      popover.style.top = `${next.top}px`;
    });
    observer.observe(popover);
    return () => observer.disconnect();
  }, [isOpen, pickerId, place, triggerRef]);
  const label = `${GITHUB_PUBLISH_LABEL}（${blocked ? "使えません" : value ? "オン" : "オフ"}）`;
  const noteId = `${pickerId}-note`;
  const reasonId = `${pickerId}-reason`;

  return (
    <div className="contents" {...containerProps}>
      <button
        type="button"
        {...triggerProps}
        aria-haspopup="dialog"
        aria-controls={pickerId}
        aria-label={label}
        aria-describedby={blocked ? noteId : undefined}
        title={label}
        popoverTarget={pickerId}
        popoverTargetAction="toggle"
        className={cn(
          "composer-model-trigger shrink-0 hover:text-accent-text focus-visible:text-accent-text",
          blocked ? "text-ink-ghost opacity-60" : value ? "text-accent-text" : "text-ink-faint",
        )}
      >
        <span className="relative shrink-0 translate-y-px">
          <GitHubIcon />
          {/* 色だけでは見分けられない人がいるため、オンは形でも示す */}
          {value && !blocked ? (
            <span aria-hidden className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-ok" />
          ) : null}
        </span>
      </button>
      <div
        {...popoverProps}
        id={pickerId}
        popover="auto"
        role="dialog"
        aria-label={GITHUB_PUBLISH_LABEL}
        className="popover-panel fixed inset-auto m-0 scrollbar-thin overflow-y-auto rounded-lg border border-line bg-panel p-3 shadow-panel"
      >
        {blocked ? (
          <div className="grid gap-2 text-xs singleColumn:text-sm">
            <p className="m-0 text-ink">{GITHUB_PUBLISH_LABEL}は使えません</p>
            <p id={noteId} className="m-0 text-2xs leading-relaxed text-ink-muted singleColumn:text-xs">
              {GITHUB_PUBLISH_BLOCKED_NOTES[blocked]}
              {blocked === "session"
                ? recovery
                  ? GITHUB_PUBLISH_RECOVERIES[recovery].note
                  : GITHUB_PUBLISH_NO_RECOVERY_NOTE
                : null}
            </p>
            {recovery && recoveryDisabledReason ? (
              <p id={reasonId} className="m-0 text-2xs text-warn-text singleColumn:text-xs">
                {recoveryDisabledReason}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {recovery ? (
                <button
                  type="button"
                  className="btn-quiet text-xs"
                  disabled={recoveryDisabledReason !== undefined}
                  aria-describedby={recoveryDisabledReason ? reasonId : undefined}
                  onClick={() => {
                    closeBySelection();
                    onRecover(recovery);
                  }}
                >
                  {GITHUB_PUBLISH_RECOVERIES[recovery].label}
                </button>
              ) : null}
              {(blocked === "agent" || blocked === "session-agent") && onEditAgent ? (
                <button type="button" className="btn-quiet text-xs" onClick={onEditAgent}>
                  エージェントを編集
                </button>
              ) : null}
              <button
                type="button"
                className="btn-quiet text-xs"
                onClick={() => {
                  closeBySelection();
                  onShowTools();
                }}
              >
                使えるツールを見る
              </button>
            </div>
          </div>
        ) : (
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <p className="m-0 text-xs text-ink singleColumn:text-sm">この会話の {GITHUB_PUBLISH_LABEL}</p>
              <ToggleSwitch
                checked={value}
                label={value ? "オン" : "オフ"}
                ariaLabel={GITHUB_PUBLISH_LABEL}
                // 無効にするとフォーカスが外れ、結果を見せる前にポップオーバーが閉じる
                onChange={(next) => {
                  if (!changing) onChange(next);
                }}
              />
            </div>
            <p className="m-0 text-2xs leading-relaxed text-ink-muted singleColumn:text-xs">{GITHUB_PUBLISH_NOTE}</p>
            {isOpen && value ? <Repositories /> : null}
          </div>
        )}
      </div>
    </div>
  );
}

type Loaded = GithubRepositoriesResponse["repositories"] | { error: string } | undefined;

/** 開くたびに取り直す。使えるリポジトリは GitHub の画面で変わる */
function Repositories() {
  const [loaded, setLoaded] = useState<Loaded>();
  const { copiedId, copyMessage, copyFailure } = useMessageCopy();
  useEffect(() => {
    let active = true;
    getGithubRepositories().then(
      ({ repositories }) => active && setLoaded(repositories),
      (error: unknown) => active && setLoaded({ error: messageFor(error) }),
    );
    return () => {
      active = false;
    };
  }, []);
  const repositories = Array.isArray(loaded) ? loaded : [];
  const failed = repositories.find(({ name }) => copyFailure(name) !== undefined)?.name;
  return (
    <div className="relative animate-rise border-t border-line/60 pt-2 text-2xs text-ink-muted singleColumn:text-xs">
      <div role="status">
        {loaded === undefined ? (
          <span className="flex items-center gap-1.5">
            <RunSpinnerIcon />
            使えるリポジトリを確かめています…
          </span>
        ) : "error" in loaded ? (
          <span className="break-words text-danger-text">{loaded.error}</span>
        ) : loaded.length === 0 ? (
          "使えるリポジトリがありません。設定 → GitHub（/settings/github）の「リポジトリを選ぶ」から選んでください。"
        ) : (
          `使えるリポジトリ（${loaded.length}）`
        )}
      </div>
      {/* 一覧とは別の領域にする。同じ領域に置くと、結果が変わるたびに一覧全体が読み直される */}
      <span role="status" className="sr-only">
        {failed
          ? `${failed} をコピーできませんでした: ${copyFailure(failed)}`
          : copiedId && `${copiedId} をコピーしました`}
      </span>
      {repositories.length > 0 ? (
        <ul className="m-0 grid list-none gap-0.5 p-0 pt-1 font-mono text-ink">
          {repositories.map(({ name }) => {
            const copied = copiedId === name;
            const failure = copyFailure(name);
            const label = `${name} をコピー`;
            return (
              <li key={name}>
                <span className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 break-all select-text">{name}</span>
                  <button
                    type="button"
                    aria-label={label}
                    title={copied ? "コピーしました" : label}
                    onClick={() => void copyMessage(name, name)}
                    className={cn(
                      "grid size-7 shrink-0 cursor-pointer place-items-center rounded-md transition-colors hover:bg-hover hover:text-ink motion-reduce:transition-none singleColumn:size-11",
                      copied ? "text-accent-text" : "text-ink-soft",
                    )}
                  >
                    <span key={String(copied)} className="animate-rise">
                      {copied ? <CheckIcon /> : <CopyIcon />}
                    </span>
                  </button>
                </span>
                {failure === undefined ? null : (
                  <span ref={revealFailure} className="block font-sans break-words text-danger-text">
                    コピーできませんでした: {failure}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/** 一覧の下端の行では、理由が面の外へ伸びて見えない */
function revealFailure(element: HTMLElement | null): void {
  element?.scrollIntoView({ block: "nearest" });
}
