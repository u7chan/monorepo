import { useRef, useState, type FormEvent } from "react";
import { parseGithubRepositoryUrl, GITHUB_REPOSITORY_URL_EXAMPLE } from "server/skill-source";
import { cn } from "../../lib/cn";
import {
  shortCommit,
  SKILL_SOURCE_APPLY_LABEL,
  SKILL_SOURCE_APPLYING_LABEL,
  SKILL_SOURCE_CHANGE_LABEL,
  SKILL_SOURCE_CHECK_LABEL,
  SKILL_SOURCE_CHECKING_NOTE,
  SKILL_SOURCE_DIALOG_TITLE,
  SKILL_SOURCE_IMPORT_LABEL,
  SKILL_SOURCE_METHODS,
  SKILL_SOURCE_METHODS_ARIA_LABEL,
  SKILL_SOURCE_NO_CHANGE_NOTE,
  SKILL_SOURCE_REGISTERED_NOTE,
  SKILL_SOURCE_REMOVE_ALL_NOTE,
  SKILL_SOURCE_RETRY_LABEL,
  SKILL_SOURCE_SYNC_TITLE,
  SKILL_SOURCE_URL_LABEL,
  SKILL_SOURCE_URL_NOTE,
  SKILL_SOURCE_ZIP_LABEL,
  SKILL_SOURCE_ZIP_NOTE,
  skillSourceName,
  skillSourceSummary,
  type SkillSourceFlow,
  type SkillSourceMethod,
} from "../../lib/skillSources";
import type { SkillSourcePreview } from "../../types";
import type { ModalDialogHandle } from "../ModalDialog";
import { WorkDialog } from "../WorkDialog";

export type SkillSourceDialogProps = {
  /** idle では開かない (mount しない) */
  flow: Exclude<SkillSourceFlow, { status: "idle" }>;
  singleColumn?: boolean;
  onUrlChange: (url: string) => void;
  onCheck: () => void;
  onRetry: () => void;
  onApply: () => void;
  /** ファイル選択は利用者の操作の中で開く必要があるため、送信の処理から直接呼ぶ */
  onPickZip: () => void;
  onClose: () => void;
};

/** インポートの入口 (GitHub / ZIP) と、GitHub の取り込み / 同期の確認を 1 つのダイアログで進める */
export function SkillSourceDialog({
  flow,
  singleColumn = false,
  onUrlChange,
  onCheck,
  onRetry,
  onApply,
  onPickZip,
  onClose,
}: SkillSourceDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const handleRef = useRef<ModalDialogHandle | null>(null);
  const [method, setMethod] = useState<SkillSourceMethod>("github");
  const busy = flow.status === "applying";
  const preview = flow.status === "review" || flow.status === "applying" ? flow.preview : null;
  const target = flow.status === "input" ? null : flow.target;
  const url = flow.status === "input" ? flow.url : target?.kind === "url" ? target.url : "";
  const choosing = flow.status === "input" || (flow.status === "checking" && flow.target.kind === "url");
  const zip = choosing && method === "zip";
  const parsed = parseGithubRepositoryUrl(url);
  // 入力を始める前は理由を出さない
  const urlReason = url.trim() === "" || parsed.ok ? null : parsed.reason;
  const error = flow.status === "input" || flow.status === "failed" ? flow.error : undefined;

  const submitButton = preview
    ? {
        label: busy
          ? SKILL_SOURCE_APPLYING_LABEL
          : preview.mode === "new"
            ? SKILL_SOURCE_IMPORT_LABEL
            : SKILL_SOURCE_APPLY_LABEL,
        disabled: busy,
      }
    : zip
      ? { label: SKILL_SOURCE_ZIP_LABEL, disabled: false }
      : flow.status === "failed"
        ? { label: SKILL_SOURCE_RETRY_LABEL, disabled: false }
        : { label: SKILL_SOURCE_CHECK_LABEL, disabled: flow.status === "checking" || !parsed.ok };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitButton.disabled) return;
    if (zip) {
      onPickZip();
      handleRef.current?.requestClose();
      return;
    }
    if (flow.status === "review") onApply();
    else if (flow.status === "failed") onRetry();
    else onCheck();
  };

  return (
    <WorkDialog
      eyebrow="SKILLS"
      title={target?.kind === "sync" ? SKILL_SOURCE_SYNC_TITLE : SKILL_SOURCE_DIALOG_TITLE}
      busy={busy}
      handleRef={handleRef}
      onClose={onClose}
      onSubmit={submit}
      initialFocusRef={cancelRef}
      submit={{ ...submitButton, tone: "primary" }}
      note={error && !zip ? { text: error, danger: true } : undefined}
      toolbar={
        choosing ? (
          <div
            role="tablist"
            aria-label={SKILL_SOURCE_METHODS_ARIA_LABEL}
            className="flex shrink-0 gap-1 border-b border-line px-3"
          >
            {SKILL_SOURCE_METHODS.map((item) => (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={method === item.value}
                onClick={() => setMethod(item.value)}
                className={cn("tab-item", method === item.value && "tab-item-active")}
                disabled={flow.status === "checking"}
              >
                {item.label}
              </button>
            ))}
          </div>
        ) : undefined
      }
      width="wide"
      body="dense"
      singleColumn={singleColumn}
    >
      {zip ? <p className="break-words text-ink-soft">{SKILL_SOURCE_ZIP_NOTE}</p> : null}

      {choosing && !zip ? (
        <div className="grid gap-1.5">
          <label htmlFor="skill-source-url" className="text-2xs font-semibold tracking-widest text-ink-faint uppercase">
            {SKILL_SOURCE_URL_LABEL}
          </label>
          <input
            id="skill-source-url"
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            value={url}
            onChange={(event) => onUrlChange(event.currentTarget.value)}
            disabled={flow.status === "checking"}
            placeholder={GITHUB_REPOSITORY_URL_EXAMPLE}
            aria-invalid={urlReason !== null}
            aria-describedby="skill-source-url-note"
            className={cn("field", singleColumn ? "text-md" : "text-xs")}
          />
          <p
            id="skill-source-url-note"
            className={cn("text-1xs leading-relaxed break-words", urlReason ? "text-warn" : "text-ink-muted")}
          >
            {urlReason ?? SKILL_SOURCE_URL_NOTE}
          </p>
        </div>
      ) : null}

      {target?.kind === "sync" && !preview ? <p className="break-words text-ink-strong">{target.name}</p> : null}
      {flow.status === "checking" ? <p className="break-words text-ink-soft">{SKILL_SOURCE_CHECKING_NOTE}</p> : null}

      {preview ? <SkillSourceReview preview={preview} fromUrl={target?.kind === "url"} /> : null}
    </WorkDialog>
  );
}

function SkillSourceReview({ preview, fromUrl }: { preview: SkillSourcePreview; fromUrl: boolean }) {
  const removed = preview.skills.filter((skill) => skill.change === "removed").length;
  const unchanged = preview.skills.every((skill) => skill.change === "unchanged");
  const commit =
    preview.currentCommit && preview.currentCommit !== preview.commit
      ? `${shortCommit(preview.currentCommit)} → ${shortCommit(preview.commit)}`
      : shortCommit(preview.commit);
  return (
    <>
      <div className="grid gap-0.5">
        <span className="min-w-0 truncate text-ink-strong" title={preview.url}>
          {skillSourceName(preview)}
        </span>
        <span className="text-2xs leading-4 text-ink-muted">コミット {commit}</span>
      </div>
      {fromUrl && preview.mode === "sync" ? (
        <p className="break-words text-ink-soft">{SKILL_SOURCE_REGISTERED_NOTE}</p>
      ) : null}
      <p className="break-words text-ink-soft">{skillSourceSummary(preview)}</p>
      {removed === preview.skills.length && removed > 0 ? (
        <p className="break-words text-warn">{SKILL_SOURCE_REMOVE_ALL_NOTE}</p>
      ) : null}
      {preview.mode === "sync" && unchanged ? (
        <p className="break-words text-ink-muted">{SKILL_SOURCE_NO_CHANGE_NOTE}</p>
      ) : null}
      <ul className="grid gap-1">
        {preview.skills.map((skill) => (
          <li key={skill.name} className="grid gap-0.5 rounded-lg border border-line px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-xs text-ink-strong">{skill.name}</span>
              <span className={cn("shrink-0 text-2xs", skill.change === "removed" ? "text-warn" : "text-ink-ghost")}>
                {SKILL_SOURCE_CHANGE_LABEL[skill.change]}
              </span>
            </div>
            <p className="line-clamp-2 text-2xs leading-4 break-words text-ink-muted">{skill.description}</p>
          </li>
        ))}
      </ul>
    </>
  );
}
