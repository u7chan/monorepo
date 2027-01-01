// SettingsSheet - 外観の切り替えと、この portal 自身の接続先
//
// 以前はヘッダーに host と https の入口を並べていたが、狭い画面では省略記号で欠けて
// 読めなかった。使う頻度の低い情報なので、ここに移して全文を読める大きさで出す。

import { useId, useState } from "react";
import type { SelfUpdateController } from "../hooks/useSelfUpdate";
import type { ThemePreference } from "../lib/theme";
import { formatTagAge, formatTagDateTime } from "../lib/tagDateTime";
import { HostLabel } from "./container/ContainerLinks";
import { ArrowUpRightIcon, CloseIcon, DrawnCheckIcon, WarningIcon } from "./icons";
import { SegmentedControl, type SegmentedOption } from "./SegmentedControl";
import { Sheet } from "./Sheet";
import { Spinner } from "./Spinner";

interface SettingsSheetProps {
  open: boolean;
  onClose: () => void;
  host: string;
  httpsUrl: string;
  isMockMode: boolean;
  preference: ThemePreference;
  onPreferenceChange: (preference: ThemePreference) => void;
  selfUpdate?: SelfUpdateController;
}

const APPEARANCE_OPTIONS: readonly SegmentedOption<ThemePreference>[] = [
  { value: "system", label: "Auto" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function SectionTitle({ children }: { children: string }) {
  return (
    <h3 className="mb-2 px-1 text-footnote font-medium tracking-wide text-label-2 uppercase">
      {children}
    </h3>
  );
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2.5">
      <dt className="shrink-0 text-callout text-label">{label}</dt>
      <dd className="min-w-0 text-right text-callout [overflow-wrap:anywhere] text-label-2">
        {children}
      </dd>
    </div>
  );
}

const TEXT_BUTTON =
  "min-h-10 rounded-control px-3 text-subhead font-medium text-accent transition-colors duration-150 can-hover:hover:bg-fill active:bg-fill";

function SelfUpdateCard({ selfUpdate }: { selfUpdate: SelfUpdateController }) {
  const [now] = useState(() => Date.now());
  const { status, deploy, phase, pending, error, startUpdate, dismissDeploy, reloadNow } =
    selfUpdate;

  if (deploy && phase) {
    return (
      <div className="mt-3 animate-fade-in rounded-tile bg-surface-2 px-4 py-3.5">
        <div className="flex items-start gap-3">
          <span
            key={phase}
            className="mt-0.5 grid size-8 shrink-0 animate-pop-in place-items-center"
          >
            {phase === "running" ? (
              <Spinner className="size-5 text-accent" />
            ) : phase === "done" ? (
              <span className="grid size-7 place-items-center rounded-full bg-live text-surface">
                <DrawnCheckIcon className="size-4" />
              </span>
            ) : (
              <WarningIcon className="size-6 text-warn" />
            )}
          </span>
          <div role="status" className="min-w-0 flex-1">
            <p className="text-subhead font-semibold [overflow-wrap:anywhere] text-label">
              {phase === "running" && (
                <>
                  Updating to <span className="font-mono">{deploy.tag}</span>
                </>
              )}
              {phase === "done" && (
                <>
                  Updated to <span className="font-mono">{deploy.tag}</span>
                </>
              )}
              {phase === "stalled" && (
                <>
                  Still waiting for <span className="font-mono">{deploy.tag}</span>
                </>
              )}
            </p>
            <p className="mt-0.5 text-footnote text-label-2">
              {phase === "running" &&
                "Portal will restart briefly and reload automatically when ready."}
              {phase === "done" && "Reloading page…"}
              {phase === "stalled" &&
                "No restart detected after 5 minutes. Check the result in Actions."}
            </p>
          </div>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1">
          {phase === "done" && (
            <button type="button" onClick={reloadNow} className={TEXT_BUTTON}>
              Reload now
            </button>
          )}
          {phase === "stalled" && (
            <button type="button" onClick={dismissDeploy} className={TEXT_BUTTON}>
              Dismiss
            </button>
          )}
          {phase !== "done" && deploy.workflowUrl && (
            <a
              href={deploy.workflowUrl}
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

  const update = status?.canDeploy ? status.update : null;
  if (!update) {
    return null;
  }

  const builtAt = formatTagDateTime(update.createdAt);
  const age = formatTagAge(update.createdAt, now);

  return (
    <div className="mt-3 rounded-tile bg-surface-2 px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-[11rem]">
          <p className="text-subhead font-semibold text-label">
            {update.isNewer ? "Update available" : "Pin to latest build"}
          </p>
          <p className="mt-0.5 font-mono text-footnote [overflow-wrap:anywhere] text-label">
            {update.latestTag}
          </p>
          {builtAt && (
            <p className="mt-0.5 text-footnote text-label-2 tabular-nums">
              {age} · <span className="font-mono">{builtAt}</span>
            </p>
          )}
          <p className="mt-1 text-footnote text-label-2">
            {update.isNewer
              ? "Portal restarts briefly and reloads automatically."
              : "Switching from latest enables automatic update checks."}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void startUpdate()}
          disabled={pending}
          className="min-h-10 shrink-0 rounded-full bg-accent-fill px-4 text-subhead font-semibold text-white transition-[filter,scale] duration-150 ease-ios can-hover:hover:brightness-110 active:scale-[0.97] active:brightness-90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="inline-flex items-center gap-2">
            {pending && <Spinner />}
            {pending ? "Starting…" : "Update"}
          </span>
        </button>
      </div>

      {error && (
        <p
          role="alert"
          className="mt-2 animate-rise-in text-footnote [overflow-wrap:anywhere] text-dead"
        >
          {error}
        </p>
      )}
    </div>
  );
}

export function SettingsSheet({
  open,
  onClose,
  host,
  httpsUrl,
  isMockMode,
  preference,
  onPreferenceChange,
  selfUpdate,
}: SettingsSheetProps) {
  const titleId = useId();
  const httpsHost = new URL(httpsUrl).host;
  const currentTag = selfUpdate?.status?.currentTag ?? null;
  const showNewBadge = Boolean(selfUpdate?.hasNewUpdate);

  return (
    <Sheet open={open} onClose={onClose} labelledBy={titleId}>
      <div className="flex max-h-[calc(100dvh-8px-max(8px,env(safe-area-inset-bottom)))] flex-col overflow-hidden rounded-card bg-sheet shadow-sheet md:max-h-[calc(100dvh-48px)]">
        <div className="flex shrink-0 items-center justify-between gap-3 px-5 pt-4">
          <h2 id={titleId} className="text-title-3 font-semibold text-label">
            Settings
          </h2>
          <button
            type="button"
            data-autofocus
            aria-label="Close"
            onClick={onClose}
            className="hit-area grid size-8 place-items-center rounded-full bg-fill text-label-2 transition-colors duration-150 can-hover:hover:bg-fill-strong active:bg-fill-strong"
          >
            <CloseIcon className="size-4" />
          </button>
        </div>

        <div className="min-h-0 space-y-6 overflow-y-auto overscroll-contain px-5 pt-4 pb-6">
          <section>
            <SectionTitle>Appearance</SectionTitle>
            <SegmentedControl
              label="Appearance"
              options={APPEARANCE_OPTIONS}
              value={preference}
              onChange={onPreferenceChange}
              className="w-full"
              segmentClassName="min-h-9 px-3"
            />
            <p className="mt-2 px-1 text-footnote text-label-2">
              Auto follows this device&rsquo;s setting.
            </p>
          </section>

          <section>
            <SectionTitle>This portal</SectionTitle>
            <dl className="divide-y divide-separator overflow-hidden rounded-tile bg-surface-2">
              <InfoRow label="Host">
                <span className="font-mono">{host}</span>
              </InfoRow>
              <InfoRow label="HTTPS">
                <a
                  href={httpsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open ${httpsUrl}`}
                  className="inline-flex items-center gap-1 font-mono text-accent"
                >
                  <span className="min-w-0">
                    <HostLabel label={httpsHost} />
                  </span>
                  <ArrowUpRightIcon className="size-4 shrink-0" />
                </a>
              </InfoRow>
              {currentTag && (
                <InfoRow label="Version">
                  <span className="inline-flex flex-wrap items-center justify-end gap-2">
                    <span className="font-mono">{currentTag}</span>
                    {showNewBadge && (
                      <span className="inline-flex shrink-0 animate-pop-in items-center gap-1 rounded-full bg-fill px-2 py-0.5 text-caption font-semibold text-info">
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-info"
                        />
                        New
                      </span>
                    )}
                  </span>
                </InfoRow>
              )}
              {isMockMode && <InfoRow label="Data">Mock data</InfoRow>}
            </dl>
            {selfUpdate && <SelfUpdateCard selfUpdate={selfUpdate} />}
          </section>
        </div>
      </div>
    </Sheet>
  );
}

export default SettingsSheet;
