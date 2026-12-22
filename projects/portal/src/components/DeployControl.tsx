// イメージタグの選択 UI。デプロイはコンテナの再作成を伴うため、一覧の行を
// その場で展開し、対象のイメージのすぐ近くで確認できるようにする。

import { useEffect, useId, useRef, useState } from "react";
import type { DeployController } from "../hooks/useDeploy";
import { collapseImageTags, describeDeployAction, type DeployAction } from "../lib/deployPlan";
import { findNewestImageTag } from "../lib/image";
import { formatTagAge, formatTagDateTime } from "../lib/tagDateTime";
import type { ImageTagOption } from "../types/container";
import { ConfirmSheet } from "./ConfirmSheet";
import { ArrowUpRightIcon, CloseIcon, DeployIcon } from "./icons";

export function DeployButton({ deploy }: { deploy: DeployController }) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);

  // パネルを閉じたとき、開く前に押したボタンへフォーカスを戻す。
  useEffect(() => {
    if (wasOpen.current && !deploy.isOpen) {
      buttonRef.current?.focus();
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
        "hit-area inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-full px-4",
        "text-subhead font-semibold text-label transition-[background-color,scale] duration-150 ease-ios",
        "can-hover:hover:bg-fill-strong active:scale-[0.97] active:bg-fill-strong",
        "disabled:cursor-not-allowed disabled:opacity-60",
        deploy.isOpen ? "bg-fill-strong" : "bg-fill",
      ].join(" ")}
    >
      {deploy.pending ? (
        <span
          aria-hidden="true"
          className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      ) : deploy.isOpen ? (
        <CloseIcon className="size-4" />
      ) : (
        <DeployIcon className="size-4" />
      )}
      {/* 開いている間は欄の中に実行ボタンがある。同じ「Deploy」を 2 つ並べない */}
      <span>{deploy.pending ? "Deploying" : deploy.isOpen ? "Close" : "Deploy"}</span>
    </button>
  );
}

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
  onSelect,
}: {
  option: ImageTagOption;
  name: string;
  checked: boolean;
  running: boolean;
  newest: boolean;
  now: number;
  onSelect: (tag: string) => void;
}) {
  const builtAt = formatTagDateTime(option.createdAt);

  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-3 py-2 transition-colors duration-150 active:bg-fill has-checked:bg-accent-wash can-hover:hover:not-has-checked:bg-fill">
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
  const visible = expanded ? deploy.tags : collapsed;
  const newestTag = findNewestImageTag(deploy.tags)?.tag;

  useEffect(() => {
    listRef.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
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
        {visible.map((option) => (
          <BuildOption
            key={option.tag}
            option={option}
            name={name}
            checked={option.tag === deploy.selectedTag}
            running={option.tag === deploy.currentTag}
            newest={option.tag === newestTag}
            now={now}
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
      <span className="inline-block max-w-full font-semibold text-label">{selectedTag}</span>
      {action === "redeploy" && <span className="font-sans"> is already running</span>}
    </p>
  );
}

export function DeployPanel({ deploy }: { deploy: DeployController }) {
  const transitionId = useId();
  const successRef = useRef<HTMLAnchorElement | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // パネルが成功表示に切り替わると選択欄が消えるため、次の操作先へフォーカスを移す。
  useEffect(() => {
    if (deploy.workflowUrl) {
      successRef.current?.focus();
    }
  }, [deploy.workflowUrl]);

  useEffect(() => {
    setConfirmOpen(false);
  }, [deploy.selectedTag]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      deploy.close();
    }
  };

  if (deploy.workflowUrl) {
    return (
      <div
        onKeyDown={handleKeyDown}
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
      >
        <div className="min-w-0 flex-1 basis-[14rem]">
          <p className="text-subhead font-semibold [overflow-wrap:anywhere] text-label">
            Deploy of <span className="font-mono">{deploy.selectedTag}</span> started
          </p>
          <p className="mt-0.5 text-footnote text-label-2">
            GitHub Actions recreates the container. This list updates when it is back up.
          </p>
        </div>
        <a
          ref={successRef}
          href={deploy.workflowUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={`inline-flex items-center gap-1.5 ${TEXT_BUTTON}`}
        >
          Open Actions
          <ArrowUpRightIcon className="size-4" />
        </a>
      </div>
    );
  }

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
      {/* 確認シートは onKeyDown の外に置く。中に置くと、シートで押した Esc が親へ伝わり、
          シートと一緒にパネルまで閉じてしまう */}
      <div onKeyDown={handleKeyDown} className="@container">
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
              <p role="alert" className="mt-2 text-footnote [overflow-wrap:anywhere] text-dead">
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
                  {deploy.pending ? "Starting…" : ACTION_LABEL[action]}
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
