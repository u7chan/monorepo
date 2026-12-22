// イメージタグの選択 UI。デプロイはコンテナの再作成を伴うため、一覧の行を
// その場で展開し、対象のイメージのすぐ近くで確認できるようにする。

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { DeployController } from "../hooks/useDeploy";
import { collapseImageTags, describeDeployAction, type DeployAction } from "../lib/deployPlan";
import { getDeployPhase, type DeployPhase, type TrackedDeploy } from "../lib/deployTracking";
import { findNewestImageTag } from "../lib/image";
import { formatTagAge, formatTagDateTime } from "../lib/tagDateTime";
import type { ImageTagOption } from "../types/container";
import { AutoHeight } from "./AutoHeight";
import { ConfirmSheet } from "./ConfirmSheet";
import { ArrowUpRightIcon, CloseIcon, DeployIcon, DrawnCheckIcon, WarningIcon } from "./icons";
import { Spinner } from "./Spinner";

interface ButtonFace {
  label: string;
  icon: ReactNode;
}

function describeButton(deploy: DeployController): ButtonFace {
  // 開いている間は欄の中に実行ボタンと経過がある。同じ「Deploy」を 2 つ並べない
  if (deploy.isOpen && !deploy.pending) {
    return { label: "Close", icon: <CloseIcon className="size-4" /> };
  }

  const phase = deploy.tracked && getDeployPhase(deploy.tracked, Date.now());
  if (deploy.pending || phase === "running") {
    return { label: "Deploying", icon: <Spinner /> };
  }
  if (phase === "done") {
    return { label: "Deployed", icon: <DrawnCheckIcon className="size-4 text-live" /> };
  }
  if (phase === "stalled") {
    return { label: "Check deploy", icon: <WarningIcon className="size-4 text-warn" /> };
  }
  return { label: "Deploy", icon: <DeployIcon className="size-4" /> };
}

export function DeployButton({ deploy }: { deploy: DeployController }) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);
  const { label, icon } = describeButton(deploy);

  // パネルを閉じたとき、開く前に押したボタンへフォーカスを戻す。完了後は自動で閉じるため、
  // 別の行を操作している人のフォーカスは奪わない。
  useEffect(() => {
    const button = buttonRef.current;
    if (
      wasOpen.current &&
      !deploy.isOpen &&
      button?.closest("article")?.contains(document.activeElement)
    ) {
      button.focus({ preventScroll: true });
    }
    wasOpen.current = deploy.isOpen;
  }, [deploy.isOpen]);

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={deploy.toggle}
      disabled={deploy.pending}
      aria-expanded={deploy.isOpen}
      className={[
        "hit-area inline-flex min-h-9 shrink-0 items-center justify-center rounded-full px-4",
        "text-subhead font-semibold text-label transition-[background-color,scale] duration-150 ease-ios",
        "can-hover:hover:bg-fill-strong active:scale-[0.97] active:bg-fill-strong",
        "disabled:cursor-not-allowed disabled:opacity-60",
        deploy.isOpen ? "bg-fill-strong" : "bg-fill",
      ].join(" ")}
    >
      <span key={label} className="inline-flex animate-fade-in items-center gap-1.5">
        {icon}
        <span>{label}</span>
      </span>
    </button>
  );
}

/** デプロイが反映された行を一度だけ光らせる。他の行を見ていても、どこが変わったか分かるように */
export function DeployedHighlight({
  deploy,
  className = "",
}: {
  deploy: DeployController;
  className?: string;
}) {
  if (deploy.tracked?.finishedAt === undefined) {
    return null;
  }

  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 animate-highlight ${className}`}
    />
  );
}

/** 完了表示を読める時間。DONE_VISIBLE_MS より先に閉じ、閉じる途中で中身が選択欄へ戻らないようにする */
const DONE_PANEL_MS = 4000;

const COLLAPSED_COUNT = 5;

const ACTION_LABEL: Record<DeployAction, string> = {
  deploy: "Deploy",
  redeploy: "Redeploy",
  rollback: "Roll back…",
};

const TEXT_BUTTON =
  "min-h-11 rounded-control px-3 text-subhead font-medium text-accent transition-colors duration-150 can-hover:hover:bg-fill active:bg-fill";

function BuildBadge({ tone, children }: { tone: "live" | "info"; children: string }) {
  return (
    <span
      className={[
        "inline-flex shrink-0 items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-caption font-semibold",
        tone === "live" ? "text-live" : "text-info",
      ].join(" ")}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${tone === "live" ? "bg-live" : "bg-info"}`}
      />
      {children}
    </span>
  );
}

function BuildOption({
  option,
  name,
  checked,
  running,
  newest,
  now,
  delay,
  onSelect,
}: {
  option: ImageTagOption;
  name: string;
  checked: boolean;
  running: boolean;
  newest: boolean;
  now: number;
  delay: number;
  onSelect: (tag: string) => void;
}) {
  const builtAt = formatTagDateTime(option.createdAt);

  return (
    <label
      style={{ animationDelay: `${delay}ms` }}
      className="flex min-h-11 animate-rise-in cursor-pointer items-center gap-3 rounded-control px-3 py-2 transition-colors duration-150 active:bg-fill has-checked:bg-accent-wash can-hover:hover:not-has-checked:bg-fill"
    >
      <input
        type="radio"
        name={name}
        value={option.tag}
        checked={checked}
        onChange={() => onSelect(option.tag)}
        className="size-[18px] shrink-0 accent-accent-fill"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-x-3 @md:flex-row @md:items-center @md:justify-between">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-mono text-subhead font-medium [overflow-wrap:anywhere] text-label">
            {option.tag}
          </span>
          {running && <BuildBadge tone="live">Running</BuildBadge>}
          {newest && <BuildBadge tone="info">Newest</BuildBadge>}
        </span>
        {builtAt && (
          <span className="shrink-0 text-footnote text-label-2 tabular-nums">
            {formatTagAge(option.createdAt, now)} · <span className="font-mono">{builtAt}</span>
          </span>
        )}
      </span>
    </label>
  );
}

/**
 * ビルドの選択。閉じた select では稼働中と選択中を見比べられないため、並べて見せる。
 */
function BuildPicker({ deploy }: { deploy: DeployController }) {
  const name = useId();
  const listRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [now] = useState(() => Date.now());

  const collapsed = collapseImageTags(deploy.tags, deploy.currentTag, COLLAPSED_COUNT);
  const collapsedTags = new Set(collapsed.map((option) => option.tag));
  const visible = expanded ? deploy.tags : collapsed;
  const newestTag = findNewestImageTag(deploy.tags)?.tag;

  // 候補は自動で取り直されることもある。別の行を操作している人のフォーカスは奪わない。
  useEffect(() => {
    const active = document.activeElement;
    const list = listRef.current;
    if (active === document.body || list?.closest("article")?.contains(active)) {
      list?.querySelector<HTMLInputElement>("input:checked")?.focus();
    }
  }, []);

  // 押したボタンが消えるため、続きから読めるよう選択中の行へフォーカスを戻す。
  useEffect(() => {
    if (expanded) {
      listRef.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
    }
  }, [expanded]);

  return (
    <fieldset disabled={deploy.pending} className="min-w-0 disabled:opacity-60">
      <legend className="sr-only">Build to deploy</legend>
      <div ref={listRef} className="-m-1 flex max-h-[25rem] flex-col gap-0.5 overflow-y-auto p-1">
        {visible.map((option, index) => (
          <BuildOption
            key={option.tag}
            option={option}
            name={name}
            checked={option.tag === deploy.selectedTag}
            running={option.tag === deploy.currentTag}
            newest={option.tag === newestTag}
            now={now}
            delay={rowDelay(collapsedTags.has(option.tag) ? index : index - collapsed.length)}
            onSelect={deploy.selectTag}
          />
        ))}
      </div>
      {collapsed.length < deploy.tags.length && !expanded && (
        <button type="button" onClick={() => setExpanded(true)} className={`mt-1 ${TEXT_BUTTON}`}>
          Show all {deploy.tags.length} builds
        </button>
      )}
    </fieldset>
  );
}

/** 上から順に出す。後ろの行ほど待たされないよう、遅れは 8 行分で止める */
function rowDelay(index: number): number {
  return Math.min(Math.max(index, 0), 8) * 25;
}

function BuildSkeleton() {
  return (
    <div role="status" className="flex animate-pulse flex-col gap-1">
      <span className="sr-only">Loading builds</span>
      <div className="h-11 rounded-control bg-fill" />
      <div className="h-11 rounded-control bg-fill" />
      <div className="h-11 rounded-control bg-fill" />
    </div>
  );
}

/**
 * 稼働中 → 選択中。押すと何から何に変わるかを、実行ボタンの隣で読み返せるようにする。
 */
function DeployTransition({
  id,
  action,
  currentTag,
  selectedTag,
}: {
  id: string;
  action: DeployAction;
  currentTag: string;
  selectedTag: string;
}) {
  return (
    <p id={id} className="min-w-0 font-mono text-footnote [overflow-wrap:anywhere] text-label-2">
      {action !== "redeploy" && currentTag && (
        <>
          <span className="inline-block max-w-full">{currentTag}</span>{" "}
          <span aria-hidden="true">→</span>
          <span className="sr-only"> to</span>{" "}
        </>
      )}
      <span
        key={selectedTag}
        className="inline-block max-w-full animate-rise-in font-semibold text-label"
      >
        {selectedTag}
      </span>
      {action === "redeploy" && <span className="font-sans"> is already running</span>}
    </p>
  );
}

const STATUS_TEXT: Record<DeployPhase, { title: (tag: ReactNode) => ReactNode; detail: string }> = {
  running: {
    title: (tag) => <>Deploying {tag}</>,
    detail: "GitHub Actions is recreating the container.",
  },
  stalled: {
    title: (tag) => <>Still waiting for {tag}</>,
    detail: "No new container after 5 minutes. Check the result in Actions.",
  },
  done: {
    title: (tag) => <>{tag} is running</>,
    detail: "The container was recreated.",
  },
};

function StatusIcon({ phase }: { phase: DeployPhase }) {
  return (
    <span key={phase} className="grid size-9 shrink-0 animate-pop-in place-items-center">
      {phase === "running" ? (
        <Spinner className="size-6 text-accent" />
      ) : phase === "done" ? (
        <span className="grid size-8 place-items-center rounded-full bg-live text-surface">
          <DrawnCheckIcon className="size-5" />
        </span>
      ) : (
        <WarningIcon className="size-7 text-warn" />
      )}
    </span>
  );
}

/** 起動したデプロイの経過。コンテナが入れ替わるまでスピナーを出し、反映されたらチェックに変える。 */
function DeployStatus({ deploy, tracked }: { deploy: DeployController; tracked: TrackedDeploy }) {
  const linkRef = useRef<HTMLAnchorElement | null>(null);
  const phase = getDeployPhase(tracked, Date.now());
  const { title, detail } = STATUS_TEXT[phase];
  const { close } = deploy;

  // 選択欄が消えるため、次の操作先へフォーカスを移す。
  useEffect(() => {
    linkRef.current?.focus();
  }, []);

  useEffect(() => {
    if (phase !== "done") {
      return;
    }
    const timer = window.setTimeout(close, DONE_PANEL_MS);
    return () => window.clearTimeout(timer);
  }, [phase, close]);

  return (
    <div className="flex animate-fade-in flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-[16rem] items-center gap-3">
        <StatusIcon phase={phase} />
        <div role="status" className="min-w-0">
          <div key={phase} className="animate-rise-in">
            <p className="text-subhead font-semibold [overflow-wrap:anywhere] text-label">
              {title(<span className="font-mono">{tracked.tag}</span>)}
            </p>
            <p className="mt-0.5 text-footnote text-label-2">{detail}</p>
          </div>
        </div>
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end">
        {phase !== "done" && (
          <button type="button" onClick={deploy.chooseAnother} className={TEXT_BUTTON}>
            Choose another build
          </button>
        )}
        {tracked.workflowUrl && (
          <a
            ref={linkRef}
            href={tracked.workflowUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex items-center gap-1.5 ${TEXT_BUTTON}`}
          >
            Open Actions
            <ArrowUpRightIcon className="size-4" />
          </a>
        )}
      </div>
    </div>
  );
}

export function DeployPanel({ deploy }: { deploy: DeployController }) {
  // 確認シートで押した Esc も、React のツリーを伝ってここへ届く。シートだけを閉じる。
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !(event.target as Element).closest("dialog")) {
      event.stopPropagation();
      deploy.close();
    }
  };

  return (
    <div onKeyDown={handleKeyDown}>
      <AutoHeight>
        {deploy.tracked ? (
          <DeployStatus deploy={deploy} tracked={deploy.tracked} />
        ) : (
          // 作り直されたコンテナに、前のコンテナへの確認や選択を引き継がない
          <DeployForm key={deploy.containerId} deploy={deploy} />
        )}
      </AutoHeight>
    </div>
  );
}

function DeployForm({ deploy }: { deploy: DeployController }) {
  const transitionId = useId();
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    setConfirmOpen(false);
  }, [deploy.selectedTag]);

  const action = describeDeployAction(deploy.tags, deploy.currentTag, deploy.selectedTag);
  const hasTags = deploy.tags.length > 0;
  const selectedCreatedAt = formatTagDateTime(
    deploy.tags.find((option) => option.tag === deploy.selectedTag)?.createdAt,
  );
  const rollbackDescription = [
    `The running image is ${deploy.currentTag}.`,
    selectedCreatedAt ? `This image was built ${selectedCreatedAt} (JST).` : null,
    "If the running image has migrated its database, the older code may fail to start or lose data.",
  ]
    .filter(Boolean)
    .join(" ");

  const handleDeploy = () => {
    if (action === "rollback") {
      setConfirmOpen(true);
      return;
    }
    void deploy.submit();
  };

  return (
    <>
      <div className="@container">
        {/* 広い行では 1 列目の幅を .list-row と揃え、一覧の縦の線を崩さない */}
        <div className="grid gap-x-2 gap-y-3 @3xl:grid-cols-[30%_minmax(0,1fr)]">
          <div className="@3xl:pr-4">
            <p className="text-subhead font-semibold text-label">Choose a build</p>
            <p className="mt-0.5 text-footnote text-label-2">
              The container is recreated from it. Build times are JST.
            </p>
          </div>

          <div className="@container min-w-0">
            {deploy.loading ? (
              <BuildSkeleton />
            ) : hasTags ? (
              <BuildPicker deploy={deploy} />
            ) : (
              !deploy.error && <p className="text-subhead text-label-2">No builds found</p>
            )}

            {deploy.error && (
              <p
                role="alert"
                className="mt-2 animate-rise-in text-footnote [overflow-wrap:anywhere] text-dead"
              >
                {deploy.error}
              </p>
            )}

            {!deploy.loading && hasTags && (
              <div className="mt-3 flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-separator pt-3">
                <div className="min-w-0 flex-1 basis-[12rem]">
                  <DeployTransition
                    id={transitionId}
                    action={action}
                    currentTag={deploy.currentTag}
                    selectedTag={deploy.selectedTag}
                  />
                </div>
                <button
                  type="button"
                  onClick={handleDeploy}
                  disabled={deploy.pending || !deploy.selectedTag}
                  aria-describedby={transitionId}
                  aria-haspopup={action === "rollback" ? "dialog" : undefined}
                  className="min-h-11 shrink-0 rounded-full bg-accent-fill px-5 text-subhead font-semibold text-white transition-[filter,scale] duration-150 ease-ios can-hover:hover:brightness-110 active:scale-[0.97] active:brightness-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span
                    key={deploy.pending ? "pending" : action}
                    className="inline-flex animate-fade-in items-center gap-2"
                  >
                    {deploy.pending && <Spinner />}
                    {deploy.pending ? "Starting…" : ACTION_LABEL[action]}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {action === "rollback" && (
        <ConfirmSheet
          open={confirmOpen}
          title={`Roll back to ${deploy.selectedTag}?`}
          description={rollbackDescription}
          confirmLabel="Roll back"
          pending={deploy.pending}
          onConfirm={() => {
            setConfirmOpen(false);
            void deploy.submit();
          }}
          onClose={() => setConfirmOpen(false)}
        />
      )}
    </>
  );
}
