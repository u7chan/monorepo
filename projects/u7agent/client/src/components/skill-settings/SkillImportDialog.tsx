import { useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import {
  SKILL_IMPORT_APPLIED_HEADING,
  SKILL_IMPORT_APPLIED_NEW_NOTE,
  SKILL_IMPORT_APPLIED_REPLACED_NOTE,
  SKILL_IMPORT_APPLYING_LABEL,
  SKILL_IMPORT_APPLY_LABEL,
  SKILL_IMPORT_DIALOG_TITLE,
  SKILL_IMPORT_FILE_LABEL,
  SKILL_IMPORT_NOTHING_NOTE,
  SKILL_IMPORT_PLANNING_NOTE,
  SKILL_IMPORT_PLAN_HEADING,
  SKILL_IMPORT_SELECT_ALL_LABEL,
  SKILL_IMPORT_SKIPPED_HEADING,
  SKILL_IMPORT_STATUS_LABEL,
  SKILL_IMPORT_STATUS_NOTE,
  skillImportPlanNote,
  skillImportSyncedNote,
  skillImportSummary,
} from "../../lib/fileSkills";
import { replaceableSkillNames, skillImportCounts, type SkillImportFlow } from "../../lib/skillArchive";
import type { SandboxSkillImportPlanEntry, SandboxSkillsImportApply } from "../../types";
import { WorkDialog } from "../WorkDialog";

export type SkillImportDialogProps = {
  /** idle では開かない (mount しない) */
  flow: Exclude<SkillImportFlow, { status: "idle" }>;
  singleColumn?: boolean;
  onToggleReplace: (name: string) => void;
  onSetReplaceAll: (selected: boolean) => void;
  onApply: () => void;
  onClose: () => void;
};

/**
 * インポートの plan を見て置き換えるスキルを選ぶ専用ダイアログ。共有の `DialogRequest` は confirm /
 * prompt の 2 種なので専用部品にし、標準挙動と焦点の復帰に任せる。
 */
export function SkillImportDialog({
  flow,
  singleColumn = false,
  onToggleReplace,
  onSetReplaceAll,
  onApply,
  onClose,
}: SkillImportDialogProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const headerCloseRef = useRef<HTMLButtonElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const busy = flow.status === "applying";
  const plan = flow.status === "review" || flow.status === "applying" ? flow.plan : null;
  const replace = flow.status === "review" || flow.status === "applying" ? flow.replace : [];
  const conflictNames = plan ? replaceableSkillNames(plan) : [];
  const selectedCount = conflictNames.filter((name) => replace.includes(name)).length;
  const counts = plan ? skillImportCounts(plan, replace) : null;
  const allSelected = conflictNames.length > 0 && selectedCount === conflictNames.length;

  // 適用するとフッターごと取り消しが消えるので、焦点を残る閉じる導線へ移す
  useEffect(() => {
    if (flow.status === "applied") headerCloseRef.current?.focus();
  }, [flow.status]);

  // 一部だけ選んだ状態は「全選択」にしない (すべて選んだ / 選んでいない の 2 値では表せない)
  useEffect(() => {
    const input = selectAllRef.current;
    if (input) input.indeterminate = selectedCount > 0 && !allSelected;
  }, [selectedCount, allSelected]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (flow.status === "review") onApply();
  };

  return (
    <WorkDialog
      eyebrow="SKILLS"
      title={SKILL_IMPORT_DIALOG_TITLE}
      busy={busy}
      onClose={onClose}
      onSubmit={submit}
      initialFocusRef={closeRef}
      // 適用するとフッター (キャンセル) が消えるので、焦点を残る閉じる導線へ移せるようにする
      closeButtonRef={headerCloseRef}
      // 適用後は実行するものが残らない。出口はヘッダーの X だけにする
      submit={
        flow.status === "applied"
          ? undefined
          : {
              label: busy ? SKILL_IMPORT_APPLYING_LABEL : SKILL_IMPORT_APPLY_LABEL,
              tone: "primary",
              disabled: busy || !counts || counts.imported === 0,
            }
      }
      width="wide"
      body="dense"
      singleColumn={singleColumn}
    >
      <div className="grid gap-0.5">
        <span className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
          {SKILL_IMPORT_FILE_LABEL}
        </span>
        <span className="min-w-0 truncate text-ink-strong" title={flow.fileName}>
          {flow.fileName}
        </span>
      </div>

      {flow.status === "planning" ? <p className="break-words text-ink-soft">{SKILL_IMPORT_PLANNING_NOTE}</p> : null}
      {plan ? <p className="break-words text-ink-muted">{skillImportPlanNote(plan.entries, plan.bytes)}</p> : null}
      {counts ? (
        <p className="break-words text-ink-soft">{skillImportSummary(counts.imported, counts.replaced)}</p>
      ) : null}
      {counts && counts.imported === 0 ? <p className="break-words text-warn">{SKILL_IMPORT_NOTHING_NOTE}</p> : null}

      {plan ? (
        <div className="grid gap-1">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <h3 className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
              {SKILL_IMPORT_PLAN_HEADING}
            </h3>
            {conflictNames.length > 0 ? (
              <label className="flex shrink-0 items-center gap-1.5 text-2xs text-ink-soft">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  className="accent-focus"
                  checked={allSelected}
                  disabled={busy}
                  onChange={(event) => onSetReplaceAll(event.currentTarget.checked)}
                />
                {SKILL_IMPORT_SELECT_ALL_LABEL}
              </label>
            ) : null}
          </div>
          {plan.skills.map((entry) => (
            <SkillImportPlanRow
              key={entry.name}
              entry={entry}
              selected={replace.includes(entry.name)}
              busy={busy}
              onToggle={onToggleReplace}
            />
          ))}
        </div>
      ) : null}

      {flow.status === "applied" ? <SkillImportResult result={flow.result} /> : null}
    </WorkDialog>
  );
}

function SkillImportPlanRow({
  entry,
  selected,
  busy,
  onToggle,
}: {
  entry: SandboxSkillImportPlanEntry;
  selected: boolean;
  busy: boolean;
  onToggle: (name: string) => void;
}) {
  const name = <span className="min-w-0 flex-1 truncate text-xs text-ink-strong">{entry.name}</span>;
  return (
    <div className="grid gap-0.5 rounded-lg border border-line px-2.5 py-2">
      <div className="flex min-w-0 items-center gap-2">
        {/* 置き換えを選べるのは同名 (conflict) の行だけ。他の状態は行の注記どおりに扱う */}
        {entry.status === "conflict" && entry.syncedSource === undefined ? (
          <label className="flex min-w-0 flex-1 items-center gap-2">
            <input
              type="checkbox"
              className="accent-focus"
              checked={selected}
              disabled={busy}
              onChange={() => onToggle(entry.name)}
            />
            {name}
          </label>
        ) : (
          name
        )}
        <span className="shrink-0 text-2xs text-ink-ghost">{SKILL_IMPORT_STATUS_LABEL[entry.status]}</span>
      </div>
      <p
        className={cn(
          "text-2xs leading-4 break-words",
          entry.status === "invalid" || entry.syncedSource ? "text-warn" : "text-ink-muted",
        )}
      >
        {entry.syncedSource ? skillImportSyncedNote(entry.syncedSource) : SKILL_IMPORT_STATUS_NOTE[entry.status]}
        {entry.reason ? ` ${entry.reason}` : ""}
      </p>
    </div>
  );
}

function SkillImportResult({ result }: { result: SandboxSkillsImportApply }) {
  return (
    <>
      <SkillImportResultGroup title={SKILL_IMPORT_APPLIED_HEADING} count={result.applied.length}>
        {result.applied.map((item) => (
          <div key={item.name} className="grid gap-0.5 rounded-lg border border-line px-2.5 py-2">
            <span className="min-w-0 truncate text-xs text-ink-strong">{item.name}</span>
            <p className="text-2xs leading-4 break-words text-ink-muted">
              {item.replaced ? SKILL_IMPORT_APPLIED_REPLACED_NOTE : SKILL_IMPORT_APPLIED_NEW_NOTE}
            </p>
          </div>
        ))}
      </SkillImportResultGroup>
      <SkillImportResultGroup title={SKILL_IMPORT_SKIPPED_HEADING} count={result.skipped.length}>
        {result.skipped.map((item) => (
          <div key={item.name} className="grid gap-0.5 rounded-lg border border-line px-2.5 py-2">
            <span className="min-w-0 truncate text-xs text-ink-strong">{item.name}</span>
            <p className="text-2xs leading-4 break-words text-ink-muted">{item.reason}</p>
          </div>
        ))}
      </SkillImportResultGroup>
    </>
  );
}

function SkillImportResultGroup({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <h3 className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
        {title} {count}
      </h3>
      {children}
    </div>
  );
}
